import type { JsonObject, KeyStrategy, StreamDescriptor } from '@portara-io/core'

import type { FieldSpec } from './config.js'
import type { ParseFailure } from './errors.js'

export interface FileRef {
  /** Path relative to the working directory, `/`-separated: what the watermark records. */
  name: string
  path: string
  size: number
  /** ISO-8601. Recorded for information; never used to skip a file. */
  mtime: string
  /** sha256 hex of the bytes. */
  hash: string
}

/** One record as the format reader produced it, before typing. */
export interface RawRecord {
  values: JsonObject
  file: FileRef
  /** 1-based: the line for CSV/NDJSON, the sheet row for XLSX, the array index + 1 for JSON. */
  row: number
}

export interface TabularFormatBase {
  headerRow: number
  columns?: string[]
  nullTokens: string[]
}

export type FormatSpec =
  | (TabularFormatBase & {
      kind: 'csv'
      encoding: string
      delimiter: string
      quote: string
      escape: string
      relaxColumnCount: boolean
    })
  | (TabularFormatBase & { kind: 'xlsx'; sheet: string | number; maxSharedStringsBytes: number })
  | { kind: 'json'; encoding: string; records?: string; lines: boolean }
  | {
      kind: 'flr'
      encoding: string
      recordSeparator: 'newline' | 'none'
      recordLength?: number
      skipLines: number
      skipFooterLines: number
      include?: { start: number; length: number; equals: string }
      columns: { name: string; start: number; length: number }[]
      relaxLineLength: boolean
      nullTokens: string[]
    }
  | {
      kind: 'xml'
      /** Undefined: the file's XML declaration or BOM decides, else utf-8. */
      encoding?: string
      records: string
      arrays: string[]
      nullTokens: string[]
      maxRecordBytes: number
    }
  | {
      kind: 'pdf'
      /** 1-based page numbers; undefined = every page. */
      pages?: number[]
      header?: { required: string[]; repeats: boolean }
      columns: { name: string; from: number; to: number }[]
      rowAnchor?: string
      ignoreLines: string[]
      endBefore?: string
      area?: { top: number; bottom: number }
      lineTolerance: number
      nullTokens: string[]
      maxBytes: number
    }

/** Locate the header by content instead of a fixed row: the first of `searchRows` rows holding every `required` name. */
export interface HeaderSpec {
  required: string[]
  searchRows: number
}

export interface FileStreamPlan {
  descriptor: StreamDescriptor
  path: string
  format: FormatSpec
  fields?: Record<string, FieldSpec>
  header?: HeaderSpec
  /**
   * Maps a typed record to the payload, before keys. `raw` carries the untyped
   * values and provenance. Returning a `ParseFailure` rejects the row through
   * `onError`, exactly like a typing failure — a profile never has to emit a
   * row it cannot map.
   */
  mapRow?: (typed: JsonObject, raw: RawRecord) => JsonObject | ParseFailure
  /**
   * Records leave out fields that have no value (XML): a declared or mapped
   * field a record does not have is skipped or null, never a failure.
   */
  sparse?: boolean
  key: KeyStrategy
  onError: 'fail' | 'reject'
  maxRejects: number
  batchSize: number
  retainRaw: boolean
  /** 0 disables inference (schema.mode: declared). */
  sampleRows: number
}

export interface FileReadPlan {
  streams: FileStreamPlan[]
}
