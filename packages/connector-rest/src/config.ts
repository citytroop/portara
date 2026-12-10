import type { JsonObject, JsonValue } from '@portara-io/core'

import { compileValidator } from '@portara-io/core'

import { configSchema } from './manifest.js'

export type AuthConfig =
  | { strategy: 'none' }
  | { strategy: 'api-key'; in: 'header' | 'query'; name: string; value: string }
  | { strategy: 'bearer'; token: string }
  | {
      strategy: 'signed-bearer'
      token: string
      privateKeyPath?: string
      privateKey?: string
      /** Default `X-Timestamp`. */
      timestampHeader?: string
      /** Default `X-Signature`. */
      signatureHeader?: string
    }
  | {
      strategy: 'oauth2-client-credentials'
      tokenUrl: string
      clientId: string
      clientSecret: string
      scope?: string
      audience?: string
      /** Where client_id/client_secret are sent. Default 'basic'. */
      credentials?: 'basic' | 'body'
    }
  | {
      strategy: 'jwt-rs256'
      privateKeyPath?: string
      privateKey?: string
      keyId?: string
      issuer: string
      audience: string
      ttlSeconds?: number
      /** Extra JWT claims. */
      claims?: JsonObject
    }

export type PaginationConfig =
  | { strategy: 'none' }
  | {
      strategy: 'page'
      param?: string
      sizeParam?: string
      size?: number
      start?: number
      /**
       * JSONPath to a total-pages number, e.g. `$.meta.totalPages`, or several
       * candidate paths tried in order (profiles only: the YAML schema takes
       * one path).
       */
      totalPagesPath?: string | string[]
      /** How pagination decides it has reached the last page. Default 'short-page'. */
      stopAt?: 'short-page' | 'total-pages'
    }
  | { strategy: 'offset'; param?: string; sizeParam?: string; size?: number }
  | { strategy: 'cursor'; tokenPath: string; param: string }
  | { strategy: 'continuation-key'; tokenPath?: string; param?: string }
  | { strategy: 'last-record'; fieldPath: string; param: string; sizeParam: string; size: number }

export type CacheMode = 'read-through' | 'replay' | 'record' | 'off'
export interface CacheConfig {
  mode?: CacheMode
  /** Duration string, e.g. 12h (default). */
  ttl?: string
}
export interface RateLimitConfig {
  maxCallsPerDay?: number
  minIntervalMs?: number
}
export interface RetryConfig {
  maxAttempts?: number
  baseDelayMs?: number
  maxDelayMs?: number
}
/** Folded in from the pipeline's top-level `incremental:` by the caller. */
export interface IncrementalConfig {
  cursorField?: string
  /**
   * How far before the last cursor a resume re-reads, as a duration.
   * Default for an incremental stream: 1 day. The batch cursor is the running
   * maximum of the cursor field, so a source that does not return rows in
   * cursor order needs the overlap to get the rows below that maximum back.
   */
  overlap?: string
  /** Whole days re-read before the last cursor, as an alternative to `overlap`. Default 1. */
  overlapDays?: number
  overlapRows?: number
  /** First window start when there is no cursor yet, or for every read when `portara extract --since` is given: an ISO date or date-time. */
  start?: string
}
/** Folded in from the pipeline's top-level `key:` by the caller. */
export interface KeyConfig {
  fields?: string[]
  strategy?: string
}

export interface RestRequestConfig {
  method?: 'GET' | 'POST'
  path: string
  query?: Record<string, string | string[]>
  headers?: Record<string, string>
  body?: JsonValue
  /** Form-encoded body. */
  form?: Record<string, string>
}
export interface WindowConfig {
  /** First `window.from` when there is no cursor yet (ISO date or date-time). */
  start?: string
  /** How `{{ window.from }}` renders. Default `date` (YYYY-MM-DD). */
  format?: 'date' | 'date-time'
  /** Zone suffix of rendered date-times: `utc` appends `Z` (default), `none` omits it. */
  zone?: 'utc' | 'none'
}
export interface RestStreamConfig {
  name: string
  request: RestRequestConfig
  /** JSONPath to the record array, e.g. `$.data[*]` or `$.transactions`. Default `$`. */
  records?: string
  keyFields?: string[]
  cursorField?: string
  window?: WindowConfig
  /** Retain the raw record in meta.raw. Default false. */
  retainRaw?: boolean
}

export interface RestConfig {
  baseUrl: string
  auth?: AuthConfig
  pagination?: PaginationConfig
  cache?: CacheConfig
  rateLimit?: RateLimitConfig
  retry?: RetryConfig
  incremental?: IncrementalConfig
  key?: KeyConfig
  streams: RestStreamConfig[]
}

export const validateRestConfig = compileValidator<RestConfig>(configSchema)
