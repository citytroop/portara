import type { JsonObject, JsonValue, KeyStrategy, StreamDescriptor } from '@portara-io/core'

import type { PaginationConfig, RestRequestConfig } from './config.js'

/**
 * The incremental window a stream reads. `overlapMs` is subtracted from the
 * resume cursor so a partition is always re-read whole (the occurrence-scope
 * rule in specs/engine-contract.md).
 */
export interface WindowSpec {
  /** First `window.from` when there is no cursor yet (ISO date or date-time). */
  start?: string
  /** How `from`/`to` render. */
  format: 'date' | 'date-time'
  /** `utc` renders date-times as ISO with a `Z`; `none` omits the zone suffix. */
  zone: 'utc' | 'none'
  /** Milliseconds re-read before the cursor. */
  overlapMs: number
}

/** Re-exported from core so profiles keep importing it from the plan module. */
export type { KeyStrategy }

/** One request shape of a stream (a profile may plan several, e.g. one per account). */
export interface RequestPlan {
  request: RestRequestConfig
  /** Rate-limit bucket, e.g. the stream name or an account id. */
  bucket: string
  /** Extra template variables, e.g. `{ partition: { id } }`. `window` is added by the reader. */
  vars: JsonObject
}

/** A payload and the raw record it was extracted from; `meta.raw` is the raw. */
export interface RowPair {
  payload: JsonObject
  raw: JsonObject
}

export interface StreamPlan {
  descriptor: StreamDescriptor
  requests: RequestPlan[]
  /**
   * JSONPath to the record array in a response body, or several candidate
   * paths tried in order — one API's own spellings, e.g. a body wrapped in a
   * gateway envelope and the bare body its documentation samples.
   */
  records: string | string[]
  pagination: PaginationConfig | undefined
  key: KeyStrategy
  cursorField?: string
  /**
   * The row's cursor value, when it is not simply `payload[cursorField]` — e.g.
   * a pending row with no settlement date yet, which partitions on its value
   * or transaction date. A row for which it returns `undefined` (or `null`)
   * still fails closed.
   */
  cursorOf?: (payload: JsonObject) => JsonValue | undefined
  window?: WindowSpec
  /** Maps a raw record to the payload, before keys. */
  mapRow?: (raw: JsonObject, req: RequestPlan) => JsonObject
  /**
   * Post-processes a whole page after `mapRow` and before keys; may change the
   * row count. Pairs carry the raw record each payload came from, so a row
   * exploded into several keeps its provenance for `meta.raw`. `req` is the
   * request the page came from, so a stream planned one request per partition
   * (e.g. one per account) can emit only that partition's rows.
   */
  afterPage?: (rows: RowPair[], req: RequestPlan) => RowPair[]
  /** In-memory rows: the reader ignores `requests` and emits one `none`-cursor batch. */
  inline?: JsonObject[]
  retainRaw: boolean
}

export interface ReadPlan {
  baseUrl: string
  streams: StreamPlan[]
}
