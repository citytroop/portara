import type { Cursor } from './cursor.js'
import type { JsonObject, JsonSchema } from './json.js'
import type { RowEnvelope } from './row.js'

/** What `discover()` returns for each stream (table, endpoint, file set). */
export interface StreamDescriptor {
  /** Unique within the source; becomes `RowMeta.streamId`. */
  name: string
  /** Declared JSON Schema of the payload, when the source knows it. */
  schema?: JsonSchema
  /** Declared natural key fields, when known. */
  keyFields?: string[]
  /** Field used for incremental cursors, when the stream supports it. */
  cursorField?: string
  /** Whether `read(stream, cursor)` can resume from a cursor. */
  supportsIncremental: boolean
}

/**
 * One unit of extraction. Every batch carries the cursor to resume *after*
 * this batch, even when the caller ignores it, so sync mode works the day the
 * binder arrives.
 */
export interface SourceBatch<P extends JsonObject = JsonObject> {
  batchId: string
  /** 0-based, strictly increasing per read() call. */
  seq: number
  streamId: string
  rows: RowEnvelope<P>[]
  cursor: Cursor
}
