import {
  type Cursor,
  type EngineContext,
  type JsonObject,
  KeyComputer,
  newBatchId,
  type RowEnvelope,
  type SourceBatch,
  type StreamDescriptor,
} from '@portara-io/core'

import type { ParseFailure } from './errors.js'
import type { FileDeps } from './files/resolve.js'
import type { FileReadPlan, FileRef, FileStreamPlan, RawRecord } from './plan.js'

import { FileParseError, isParseFailure, RejectLimitError } from './errors.js'
import { applyFields } from './fields/parse.js'
import { resolveFiles } from './files/resolve.js'
import { Watermark } from './files/watermark.js'
import { csvRows } from './formats/csv.js'
import { flrRecords } from './formats/flr.js'
import { jsonRecords } from './formats/json.js'
import { pdfRecords } from './formats/pdf.js'
import { tabularRecords } from './formats/tabular.js'
import { xlsxRows } from './formats/xlsx.js'
import { xmlRecords } from './formats/xml.js'
import { type ColumnSummary, emptySummary, observe, toJsonSchema } from './infer/summary.js'
import { RejectsWriter } from './rejects.js'

export interface FileStats {
  files: { matched: number; read: number; skipped: number; withRejects: number }
  /** `skipped` is present only for formats that can skip records (flr). */
  rows: { emitted: number; empty: number; rejected: number; skipped?: number }
  /** PDF only: pages read, and pages that had no header line while one was expected on every page. */
  pages?: { read: number; withoutHeader: number }
  rejectsPath?: string
}

export const zeroFileStats = (): FileStats => ({
  files: { matched: 0, read: 0, skipped: 0, withRejects: 0 },
  rows: { emitted: 0, empty: 0, rejected: 0 },
})

const noop = (): void => undefined

/** What a format reader reports besides records. `page` is used by the PDF reader only. */
export interface Counters {
  empty(): void
  skipped(): void
  page(hasHeader: boolean): void
}

/** For the discover() sample: stats describe the extraction alone. */
const SILENT: Counters = { empty: noop, skipped: noop, page: noop }

/**
 * Turns a `FileReadPlan` into batches: files in name order, records typed,
 * keys scoped per file, and the watermark of fully consumed files on every
 * batch (specs/engine-contract.md, "File-watermark cursor").
 */
export class FileReader {
  private readonly stats: FileStats = zeroFileStats()
  private readonly rejects = new Map<string, RejectsWriter>()

  constructor(
    private readonly plan: FileReadPlan,
    private readonly ctx: EngineContext,
    private readonly deps: FileDeps,
  ) {}

  private streamPlan(name: string): FileStreamPlan {
    const sp = this.plan.streams.find((s) => s.descriptor.name === name)
    if (!sp) throw new Error(`no stream "${name}" in plan`)
    return sp
  }

  /**
   * Records of one file in the plan's format. Row-level failures are yielded;
   * structural ones throw. `counters` is the extraction counter — the
   * discover() sample passes SILENT so stats describe the extraction alone.
   */
  private records(
    file: FileRef,
    sp: FileStreamPlan,
    counters: Counters,
  ): AsyncIterable<RawRecord | ParseFailure> {
    switch (sp.format.kind) {
      case 'csv':
        return tabularRecords(csvRows(file, sp.format), sp.format, sp.header, file, counters.empty)
      case 'xlsx':
        return tabularRecords(xlsxRows(file, sp.format), sp.format, sp.header, file, counters.empty)
      case 'json':
        return jsonRecords(file, sp.format)
      case 'flr':
        return flrRecords(file, sp.format, counters.empty, counters.skipped)
      case 'xml':
        return xmlRecords(file, sp.format)
      case 'pdf':
        return pdfRecords(file, sp.format, counters.page)
    }
  }

  /** One record as the stream emits it under a map: typed, then mapped; undefined when either step fails. */
  private mapped(rec: RawRecord, sp: FileStreamPlan): JsonObject | undefined {
    const typed = applyFields(rec, sp.fields, sp.sparse)
    if (!typed.ok || sp.mapRow === undefined) return undefined
    const out = sp.mapRow(typed.payload, rec)
    return isParseFailure(out) ? undefined : out
  }

  async discover(): Promise<StreamDescriptor[]> {
    const out: StreamDescriptor[] = []
    for (const sp of this.plan.streams) {
      if (sp.descriptor.schema !== undefined) {
        out.push(sp.descriptor)
        continue
      }
      if (sp.sampleRows === 0) {
        out.push({
          ...sp.descriptor,
          schema: toJsonSchema({}, sp.mapRow === undefined ? sp.fields : undefined),
        })
        continue
      }
      const columns: Record<string, ColumnSummary> = {}
      // Under a map the schema describes the output record: nested outputs are objects, the rest is inferred from mapped values.
      const nested = new Set<string>()
      let sampled = 0
      const files = await resolveFiles(sp.path, this.deps)
      outer: for (const file of files) {
        for await (const rec of this.records(file, sp, SILENT)) {
          if (isParseFailure(rec)) continue
          const sample = sp.mapRow === undefined ? rec.values : this.mapped(rec, sp)
          if (sample === undefined) continue
          for (const [name, value] of Object.entries(sample)) {
            if (sp.mapRow !== undefined && typeof value === 'object' && value !== null) {
              nested.add(name)
              continue
            }
            observe((columns[name] ??= emptySummary()), value)
          }
          if (++sampled >= sp.sampleRows) break outer
        }
      }
      const schema = toJsonSchema(columns, sp.mapRow === undefined ? sp.fields : undefined)
      for (const name of nested) {
        ;(schema['properties'] as JsonObject)[name] = { type: 'object' }
      }
      out.push({ ...sp.descriptor, schema })
    }
    return out
  }

  async *read(stream: StreamDescriptor, cursor?: Cursor): AsyncIterable<SourceBatch> {
    const sp = this.streamPlan(stream.name)
    const files = await resolveFiles(sp.path, this.deps)
    this.stats.files.matched += files.length
    const wm = Watermark.fromCursor(cursor)
    const expectsHeader = sp.format.kind === 'pdf' && sp.format.header?.repeats === true
    const counters: Counters = {
      empty: () => {
        this.stats.rows.empty++
      },
      skipped: () => {
        this.stats.rows.skipped = (this.stats.rows.skipped ?? 0) + 1
      },
      page: (hasHeader) => {
        const pages = (this.stats.pages ??= { read: 0, withoutHeader: 0 })
        pages.read++
        if (expectsHeader && !hasHeader) pages.withoutHeader++
      },
    }
    // Always present for a format that can produce them, so a report shows 0 rather than nothing.
    if (sp.format.kind === 'flr') this.stats.rows.skipped ??= 0
    if (sp.format.kind === 'pdf') this.stats.pages ??= { read: 0, withoutHeader: 0 }
    let ordinal = 0
    let seq = 0
    let emitted = false
    const batchOf = (rows: RowEnvelope[]): SourceBatch => {
      emitted = true
      const batchId = newBatchId()
      for (const r of rows) r.meta.batchId = batchId
      return { batchId, seq: seq++, streamId: stream.name, rows, cursor: wm.toCursor() }
    }
    const reject = async (f: ParseFailure, raw: JsonObject): Promise<void> => {
      if (sp.onError === 'fail') throw new FileParseError(f)
      let w = this.rejects.get(stream.name)
      if (!w) {
        w = new RejectsWriter(this.ctx.workDir, this.ctx.runId, stream.name)
        this.rejects.set(stream.name, w)
      }
      await w.write(f, raw)
      this.stats.rejectsPath = w.path
      if (++this.stats.rows.rejected > sp.maxRejects) {
        throw new RejectLimitError(this.stats.rows.rejected, sp.maxRejects)
      }
    }

    for (const file of files) {
      if (wm.has(file)) {
        this.stats.files.skipped++
        continue
      }
      this.stats.files.read++
      // The file is the occurrence partition, so a fresh computer per file
      // bounds the content-hash occurrence map to one file's distinct rows.
      const keys = new KeyComputer(sp.key, stream.name)
      let rejectedHere = 0
      let pending: RowEnvelope[] = []
      for await (const rec of this.records(file, sp, counters)) {
        if (isParseFailure(rec)) {
          await reject(rec, {})
          rejectedHere++
          continue
        }
        const typed = applyFields(rec, sp.fields, sp.sparse)
        if (!typed.ok) {
          await reject(typed.failure, rec.values)
          rejectedHere++
          continue
        }
        const mapped = sp.mapRow ? sp.mapRow(typed.payload, rec) : typed.payload
        if (isParseFailure(mapped)) {
          await reject(mapped, rec.values)
          rejectedHere++
          continue
        }
        const payload = mapped
        let idempotencyKey: string
        try {
          idempotencyKey = keys.keyFor(payload, file.name)
        } catch (err) {
          // A null natural-key field is this row's problem, not the run's.
          if ((err as Error).name !== 'MissingKeyFieldError') throw err
          const field = (err as { field?: string }).field
          await reject(
            {
              file: file.name,
              row: rec.row,
              ...(field === undefined ? {} : { column: field }),
              reason: 'key field is null or missing',
            },
            rec.values,
          )
          rejectedHere++
          continue
        }
        const meta: RowEnvelope['meta'] = {
          idempotencyKey,
          sourceId: this.ctx.sourceId,
          streamId: stream.name,
          runId: this.ctx.runId,
          batchId: '',
          ordinal: ordinal++,
          extractedAt: this.ctx.now().toISOString(),
        }
        if (sp.retainRaw) meta.raw = rec.values
        pending.push({ payload, meta })
        this.stats.rows.emitted++
        if (pending.length >= sp.batchSize) {
          yield batchOf(pending)
          pending = []
        }
      }
      // A file with rejects stays out of the watermark: fixing the YAML and
      // re-running must read it again.
      if (rejectedHere === 0) wm.add(file)
      else this.stats.files.withRejects++
      yield batchOf(pending)
    }
    // Nothing new still yields one batch, so a caller persisting `end.cursor`
    // keeps the watermark instead of overwriting it with `none`.
    if (!emitted) yield batchOf([])
  }

  getStats(): FileStats {
    return structuredClone(this.stats)
  }

  async close(): Promise<void> {
    for (const w of this.rejects.values()) await w.close()
  }
}
