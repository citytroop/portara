import type { CursorKind } from './cursor.js'
import type { JsonSchema, JsonValue } from './json.js'

export type TextLook = 'date' | 'date-time' | 'decimal' | 'integer' | 'uuid'

/** Statistics of one field of a sampled stream. Never a value: shapes, counts and lengths only. */
export interface ProfileField {
  /** Dotted path for a nested field, depth at most 3. */
  path: string
  /** JSON type → count across the sample (`string`, `number`, `boolean`, `object`, `array`, `null`). */
  types: Record<string, number>
  /** The most frequent JSON type. */
  type: string
  textLooksLike?: { kind: TextLook; share: number }
  nulls: number
  distinct: number
  distinctCapped: boolean
  length?: { min: number; max: number }
  shapes: { shape: string; count: number }[]
  candidateKey: boolean
  candidateCursor: boolean
}

export interface ProfileStream {
  name: string
  supportsIncremental: boolean
  cursorKind?: CursorKind
  declaredSchema?: JsonSchema
  rowsSampled: number
  batchesRead: number
  fields: ProfileField[]
  /** Nested keys present in fewer than 10 % of rows: counted, not listed (map-like objects). */
  otherKeys: number
  candidateKeys: string[][]
  candidateCursors: string[]
  declaredKeyFields?: string[]
  declaredCursorField?: string
}

/** `.portara/profiles/<sourceId>.json`, written by `portara introspect`. */
export interface SourceProfile {
  profileVersion: 1
  sourceId: string
  type: string
  pipeline: string
  generatedAt: string
  runId: string
  sampleRows: number
  streams: ProfileStream[]
}

/** `.portara/profiles/<sourceId>.samples.json`, opt-in, mode 0600. The only place raw values are kept. */
export interface SamplesDocument {
  profileVersion: 1
  sourceId: string
  generatedAt: string
  streams: Record<string, Record<string, JsonValue[]>>
}
