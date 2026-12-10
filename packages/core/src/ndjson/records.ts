import type { Cursor } from '../types/cursor.js'
import type { RowEnvelope } from '../types/row.js'
import type { StreamDescriptor } from '../types/stream.js'
import type { RowFailure } from '../types/transform.js'

/**
 * The Portara NDJSON debug/staging format: one JSON object per `\n`-terminated
 * line. A file is: one `header`, then for each batch its `row` lines followed by
 * one `batch` line, then one `end`. See specs/ndjson-format.md.
 */
export const NDJSON_FORMAT = 'portara-ndjson'
export const NDJSON_FORMAT_VERSION = 1

export interface HeaderRecord {
  type: 'header'
  format: typeof NDJSON_FORMAT
  formatVersion: typeof NDJSON_FORMAT_VERSION
  runId: string
  sourceId: string
  stream: StreamDescriptor
  startedAt: string
}

export interface RowRecord {
  type: 'row'
  row: RowEnvelope
}

/** One poison row of a failed stream: the original envelope plus what failed. */
export interface FailedRecord {
  type: 'failed'
  failure: RowFailure
}

export interface BatchRecord {
  type: 'batch'
  batchId: string
  seq: number
  streamId: string
  rowCount: number
  /** Failed lines since the previous batch line; absent when 0. */
  failed?: number
  /** Cursor to resume *after* this batch. */
  cursor: Cursor
}

export interface EndRecord {
  type: 'end'
  rows: number
  batches: number
  /** Total failed lines; absent when 0. */
  failed?: number
  /** Cursor of the last batch (or `none` when there were no batches). */
  cursor: Cursor
  finishedAt: string
}

export type NdjsonRecord = HeaderRecord | RowRecord | FailedRecord | BatchRecord | EndRecord

export const NDJSON_RECORD_TYPES: readonly NdjsonRecord['type'][] = [
  'header',
  'row',
  'failed',
  'batch',
  'end',
]

export function isNdjsonRecord(value: unknown): value is NdjsonRecord {
  return (
    typeof value === 'object' &&
    value !== null &&
    NDJSON_RECORD_TYPES.includes((value as { type?: unknown }).type as NdjsonRecord['type'])
  )
}
