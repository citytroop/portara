import {
  type Cursor,
  type EngineContext,
  type JsonObject,
  type JsonValue,
  KeyComputer,
  newBatchId,
  NO_CURSOR,
  type RowEnvelope,
  type RowMeta,
  type SourceBatch,
  type StreamDescriptor,
} from '@portara-io/core'

import type { RestRuntime } from './engine.js'
import type { HttpRequest } from './http/request.js'
import type { ReadPlan, RequestPlan, RowPair, StreamPlan } from './plan.js'

import { maxCursor, windowFor } from './cursor.js'
import { ConfigError, ExtractionError, PaginationError } from './errors.js'
import { extractRecords, jsonPath } from './extract/jsonpath.js'
import { renderRequest } from './extract/template.js'
import { requestKey } from './http/request.js'
import { MAX_PAGES, paginator } from './pagination/paginator.js'

/**
 * Turns a `ReadPlan` into batches: one paginated HTTP walk per `RequestPlan`,
 * records extracted by JSONPath, keys computed at extraction and a cursor on
 * every batch (the running maximum of the stream's cursor field).
 */
export class RestReader {
  constructor(
    private readonly plan: ReadPlan,
    private readonly ctx: EngineContext,
    private readonly rt: RestRuntime,
  ) {}

  async discover(): Promise<StreamDescriptor[]> {
    return this.plan.streams.map((s) => s.descriptor)
  }

  async *read(stream: StreamDescriptor, cursor?: Cursor): AsyncIterable<SourceBatch> {
    const sp = this.plan.streams.find((s) => s.descriptor.name === stream.name)
    if (!sp) throw new Error(`no stream "${stream.name}" in plan`)

    const keys = new KeyComputer(sp.key, stream.name)
    const state: ReadState = { ordinal: 0, seq: 0, cursorValue: cursorValueOf(cursor) }

    if (sp.inline) {
      const pairs = sp.inline.map((row) => ({ payload: row, raw: row }))
      yield this.batchOf(sp, stream.name, stream.name, keys, state, pairs, NO_CURSOR)
      return
    }

    const pager = paginator(sp.pagination, jsonPath, stream.name)
    const window = windowFor(cursor, sp.window, this.ctx.now())
    const windowVars: JsonObject = { to: window.to, today: window.today }
    if (window.from !== undefined) windowVars.from = window.from

    for (const rp of sp.requests) {
      const vars: JsonObject = { ...rp.vars, window: windowVars }
      let req: HttpRequest | undefined = pager.first(this.render(rp, vars))
      const sent = new Set<string>()

      for (let pages = 0; req; pages++) {
        if (pages >= MAX_PAGES) {
          throw new PaginationError(stream.name, `pagination exceeded ${MAX_PAGES} pages`)
        }
        const rk = requestKey(req)
        if (sent.has(rk)) {
          throw new PaginationError(stream.name, `pagination loop detected: ${req.url}`)
        }
        sent.add(rk)

        const res = await this.rt.http.send(req, { bucket: rp.bucket })
        const raws = extractRecords(res.body, sp.records)
        const mapRow = sp.mapRow
        const mapped: RowPair[] = raws.map((raw) => ({
          payload: mapRow ? mapRow(raw, rp) : raw,
          raw,
        }))
        const rows = sp.afterPage ? sp.afterPage(mapped, rp) : mapped

        yield this.batchOf(sp, stream.name, rp.bucket, keys, state, rows)
        // The paginator always sees the raw page: afterPage may add or drop rows.
        req = pager.next(req, res, raws.length, raws[raws.length - 1])
      }
    }
  }

  private render(rp: RequestPlan, vars: JsonObject): HttpRequest {
    try {
      return renderRequest(rp.request, this.plan.baseUrl, vars)
    } catch (err) {
      throw new ConfigError((err as Error).message)
    }
  }

  /**
   * One batch: keys, meta and the batch cursor. Every payload carries the raw
   * record it came from, so `meta.raw` is right even when `afterPage` exploded
   * one record into several rows.
   */
  private batchOf(
    sp: StreamPlan,
    streamId: string,
    bucket: string,
    keys: KeyComputer,
    state: ReadState,
    pairs: RowPair[],
    forcedCursor?: Cursor,
  ): SourceBatch {
    const batchId = newBatchId()
    const field = sp.cursorField
    const rows: RowEnvelope[] = pairs.map(({ payload, raw }) => {
      const ordinal = state.ordinal++
      const cv =
        field === undefined ? undefined : sp.cursorOf ? sp.cursorOf(payload) : payload[field]
      if (field !== undefined && (cv === undefined || cv === null)) {
        throw new ExtractionError(field, `row ${ordinal} has no value for cursor field`)
      }
      const partition = field !== undefined ? String(cv) : bucket
      state.cursorValue = maxCursor(state.cursorValue, cv)
      const meta: RowMeta = {
        idempotencyKey: keys.keyFor(payload, partition),
        sourceId: this.ctx.sourceId,
        streamId,
        runId: this.ctx.runId,
        batchId,
        ordinal,
        extractedAt: this.ctx.now().toISOString(),
      }
      if (sp.retainRaw) meta.raw = raw
      return { payload, meta }
    })
    // The batch cursor is the running maximum seen so far — the value to resume
    // *after* this batch. The engine cannot know the source's order, so a later
    // batch may still carry smaller values (as here, an unordered API): the
    // configured overlap (one day by default for an incremental stream) is what
    // makes a resume from this cursor re-read them.
    const cursor: Cursor =
      forcedCursor ??
      (field !== undefined && state.cursorValue !== undefined
        ? { kind: 'timestamp', value: state.cursorValue }
        : NO_CURSOR)
    return { batchId, seq: state.seq++, streamId, rows, cursor }
  }
}

interface ReadState {
  ordinal: number
  seq: number
  cursorValue: JsonValue | undefined
}

function cursorValueOf(cursor: Cursor | undefined): JsonValue | undefined {
  return cursor?.kind === 'timestamp' ? cursor.value : undefined
}
