import type { JsonObject, JsonValue } from './json.js'

/**
 * Metadata attached to every row by the source engine at extraction.
 * The idempotency key is computed here, never later — retrofitting keys is the
 * one thing that cannot be done after the fact.
 */
export interface RowMeta {
  /** Stable, deterministic key: natural key, a domain strategy, or sha256 content hash. */
  idempotencyKey: string
  /** The `source.id` from the pipeline/engine YAML. */
  sourceId: string
  /** The stream name as returned by `discover()`. */
  streamId: string
  /** ULID of the extraction run (from EngineContext). */
  runId: string
  /** ULID of the batch this row was emitted in. */
  batchId: string
  /** 0-based, strictly increasing position of the row within the stream for this run. */
  ordinal: number
  /** ISO-8601 timestamp of extraction. */
  extractedAt: string
  /** Optional raw source record, retained for exception snapshots and audits. */
  raw?: JsonValue
}

export interface RowEnvelope<P extends JsonObject = JsonObject> {
  payload: P
  meta: RowMeta
}
