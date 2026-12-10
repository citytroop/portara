import type { JsonValue } from './json.js'

/**
 * Cursor kinds an engine may emit. The value shape is per kind:
 * - `none`            value is null; the stream is not incremental
 * - `timestamp`       ISO-8601 string of the last seen updated_at/bookingDate
 * - `keyset`          last seen monotonic id (string or number)
 * - `token`           opaque API continuation token (e.g. a `continuation_key`)
 * - `file-watermark`  array of { name, mtime, hash } for files already consumed
 * - `custom`          engine-defined JSON; the binder stores it opaquely
 */
export type CursorKind = 'none' | 'timestamp' | 'keyset' | 'token' | 'file-watermark' | 'custom'

export const CURSOR_KINDS: readonly CursorKind[] = [
  'none',
  'timestamp',
  'keyset',
  'token',
  'file-watermark',
  'custom',
]

export interface Cursor {
  kind: CursorKind
  value: JsonValue
}

export const NO_CURSOR: Cursor = Object.freeze({ kind: 'none', value: null }) as Cursor
