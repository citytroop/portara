import {
  assertMergeKeys,
  KEY_COLUMN,
  NO_CURSOR,
  type Cursor,
  type DestinationConnector,
  type EngineContext,
  type HeaderRecord,
  type JsonSchema,
  type NdjsonRecord,
  type NdjsonSink,
  type RowEnvelope,
  type RowFailure,
  type SchemaDiff,
  type WriteDisposition,
} from '@portara-io/core'

import { writeWithBisection } from './failures.js'
import { SchemaBuilder, toJsonSchema } from './schema.js'

/** The input is not a complete, clean extract (truncated, malformed, or holds failed records). */
export class LoadInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LoadInputError'
  }
}

/** `ddl: none` but the destination needs schema changes. */
export class LoadDdlError extends Error {
  readonly diff: SchemaDiff
  constructor(message: string, diff: SchemaDiff) {
    super(message)
    this.name = 'LoadDdlError'
    this.diff = diff
  }
}

export interface RunLoadOptions {
  /** Re-openable input: called once for pass 1, once for pass 2. */
  open: () => AsyncIterable<NdjsonRecord>
  destination: DestinationConnector
  disposition: WriteDisposition
  ddl: 'managed' | 'none'
  /** Absent in --dry-run. */
  failed?: NdjsonSink
  ctx: EngineContext
  dryRun?: boolean
  maxRowErrors?: number
}

export interface LoadRunSummary {
  header?: HeaderRecord
  schema: JsonSchema
  diff: SchemaDiff
  rows: { read: number; written: number; rejected: number }
  batches: number
  /** Input end cursor (the last durable one on abort). */
  cursor: Cursor
  aborted: boolean
  /** prepare() ran (managed, non-empty diff, not dry-run). */
  applied: boolean
  /**
   * Set when the abort's own rollback also failed, so the target may hold part of this
   * load. Reported alongside the abort rather than in place of it.
   */
  rollbackError?: string
}

interface Plan {
  header: HeaderRecord
  schema: JsonSchema
  diff: SchemaDiff
  read: number
  cursor: Cursor
}

/** Pass 1: validate stream shape, derive the schema, ask the destination for its diff. */
async function plan(opts: RunLoadOptions): Promise<Plan> {
  // Before a line is read or a target is touched: a key list no target can honour.
  assertMergeKeys(opts.disposition)
  let header: HeaderRecord | undefined
  const builder = new SchemaBuilder()
  let read = 0
  let buffered = 0
  for await (const rec of opts.open()) {
    if (rec.type === 'header') {
      if (header) throw new LoadInputError('input has more than one header record')
      header = rec
      continue
    }
    if (!header) throw new LoadInputError(`input has a ${rec.type} record before its header`)
    if (rec.type === 'failed') {
      throw new LoadInputError('input contains failed records; load reads clean streams')
    }
    if (rec.type === 'row') {
      builder.observe(rec.row.payload)
      read += 1
      buffered += 1
      continue
    }
    if (rec.type === 'batch') {
      buffered = 0
      continue
    }
    if (buffered > 0) {
      throw new LoadInputError(`input has ${buffered} rows after its last batch record`)
    }
    const schema = toJsonSchema(builder.finish(header.stream.schema))
    const diff = await opts.destination.diff(header.stream.name, schema, opts.disposition)
    return { header, schema, diff, read, cursor: rec.cursor }
  }
  throw new LoadInputError('input ended without an end record (truncated extract)')
}

function mergeKeyFailure(row: RowEnvelope, disposition: WriteDisposition): RowFailure | undefined {
  if (disposition.mode !== 'merge') return undefined
  for (const k of disposition.keys) {
    // KEY_COLUMN lives in meta.idempotencyKey, not in the payload: it is never absent.
    if (k === KEY_COLUMN) continue
    const v = Object.hasOwn(row.payload, k) ? row.payload[k] : undefined
    if (v === undefined || v === null) {
      return {
        row,
        stepId: 'load',
        errorClass: 'terminal',
        message: `null value in merge key "${k}"`,
      }
    }
  }
  return undefined
}

/**
 * Two passes over a re-openable clean NDJSON stream: plan (schema + DDL diff),
 * then write batch by batch. A poison row is isolated by bisection and written
 * to the `failed` stream; the failed stream mirrors the input's header,
 * checkpoints and end. Destination is told to commit on success and roll back
 * on abort or any thrown error.
 */
export async function runLoad(opts: RunLoadOptions): Promise<LoadRunSummary> {
  const { destination, disposition, failed, maxRowErrors } = opts
  const p = await plan(opts)
  const stream = p.header.stream.name
  const summary: LoadRunSummary = {
    header: p.header,
    schema: p.schema,
    diff: p.diff,
    rows: { read: p.read, written: 0, rejected: 0 },
    batches: 0,
    cursor: p.cursor,
    aborted: false,
    applied: false,
  }

  const d = p.diff
  if (
    opts.ddl === 'none' &&
    (d.createTable ||
      d.addColumns.length > 0 ||
      d.alterColumns.length > 0 ||
      d.statements.length > 0)
  ) {
    throw new LoadDdlError(`destination "${stream}" needs schema changes but ddl is "none"`, d)
  }
  if (opts.dryRun) return summary

  let rollbackAttempted = false
  try {
    // ddl "none" proceeds only when the target needs no DDL at all; prepare always runs,
    // because it also binds the schema (column kinds, file layout, parent dirs).
    await destination.prepare(stream, p.schema, disposition)
    summary.applied = d.statements.length > 0
    await failed?.header({
      runId: p.header.runId,
      sourceId: p.header.sourceId,
      stream: p.header.stream,
      startedAt: p.header.startedAt,
    })

    let buffer: RowEnvelope[] = []
    let lastCheckpointed: Cursor = NO_CURSOR
    let ended = false
    for await (const rec of opts.open()) {
      if (rec.type === 'row') {
        buffer.push(rec.row)
        continue
      }
      if (rec.type === 'batch') {
        const rows = buffer
        buffer = []
        const failures: RowFailure[] = []
        const writable: RowEnvelope[] = []
        for (const row of rows) {
          const bad = mergeKeyFailure(row, disposition)
          if (bad) failures.push(bad)
          else writable.push(row)
        }
        const res = await writeWithBisection(destination, stream, writable, disposition)
        failures.push(...res.failures)
        summary.rows.written += res.written
        summary.rows.rejected += failures.length
        if (maxRowErrors !== undefined && summary.rows.rejected > maxRowErrors) {
          if (failed) for (const f of failures) await failed.failure(f)
          summary.aborted = true
          summary.cursor = lastCheckpointed
          rollbackAttempted = true
          try {
            await destination.finish?.('rollback')
          } catch (e) {
            // The row errors are the diagnosis the caller needs; a rollback that throws
            // on top of them must not replace the abort report, only annotate it.
            summary.rollbackError = e instanceof Error ? e.message : String(e)
          }
          return summary
        }
        if (failed) {
          for (const f of failures) await failed.failure(f)
          await failed.checkpoint({
            batchId: rec.batchId,
            seq: rec.seq,
            streamId: rec.streamId,
            cursor: rec.cursor,
          })
        }
        lastCheckpointed = rec.cursor
        summary.batches += 1
        continue
      }
      if (rec.type === 'end') {
        await failed?.end({ finishedAt: rec.finishedAt })
        summary.cursor = rec.cursor
        ended = true
        break
      }
    }
    if (!ended) throw new LoadInputError('input ended without an end record (truncated extract)')
    await destination.finish?.('commit')
    return summary
  } catch (err) {
    if (!rollbackAttempted) {
      try {
        await destination.finish?.('rollback')
      } catch {
        // keep the original error
      }
    }
    throw err
  }
}
