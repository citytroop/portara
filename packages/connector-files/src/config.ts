import { compileValidator } from '@portara-io/core'

import type { FieldMap } from './map/spec.js'

import {
  csvConfigSchema,
  flrConfigSchema,
  jsonConfigSchema,
  pdfConfigSchema,
  xlsxConfigSchema,
  xmlConfigSchema,
} from './manifest.js'

export type FieldSpec =
  | { type: 'string' }
  | { type: 'integer' }
  | { type: 'number' }
  | {
      type: 'decimal'
      /** Default '.'; `locale` sets both separators. */
      decimalSeparator?: string
      /** Default none. */
      groupSeparator?: string
      /** en → . and , · de/el → , and . · fr → , and space (or narrow no-break space). */
      locale?: 'en' | 'de' | 'el' | 'fr'
      /** Fixed number of decimals in the output; required for a meaningful scale from XLSX numeric cells. */
      scale?: number
      /** The text is digits only and the last n of them are decimals: 000000012345 with 2 is 123.45. */
      impliedDecimals?: number
    }
  | { type: 'boolean'; trueTokens?: string[]; falseTokens?: string[] }
  | { type: 'date'; pattern?: string }
  | { type: 'datetime'; pattern?: string; timezone?: string }

export interface SchemaConfig {
  mode?: 'infer' | 'declared'
  /** Rows sampled for inference in discover(). Default 1000. */
  sampleRows?: number
  /** Accepted and ignored until M4. */
  onConflict?: 'widen' | 'exception' | 'fail'
}

export interface KeyConfig {
  fields?: string[]
  strategy?: string
}

export interface HeaderOptions {
  /** Column names the header row must hold. */
  required: string[]
  /** Rows searched from the top. Default 20. */
  searchRows?: number
}

export interface TabularOptions {
  /** 1-based row of the column names; 0 = no header (then `columns` is required). Default 1. */
  headerRow?: number
  /** Locate the header by content instead of `headerRow`. */
  header?: HeaderOptions
  /** Column names, when there is no header or to override it. */
  columns?: string[]
  /** Values read as null. Default ['']. */
  nullTokens?: string[]
}

export interface CsvOptions extends TabularOptions {
  /** A WHATWG encoding label: utf-8 (default), windows-1253, latin1, utf-16le, … */
  encoding?: string
  delimiter?: string
  quote?: string
  escape?: string
  /** A row with fewer cells than the header gets nulls instead of failing. Default false. */
  relaxColumnCount?: boolean
}

export interface XlsxOptions extends TabularOptions {
  /** Sheet name or 1-based index. Default 1. */
  sheet?: string | number
  /** Default 67108864 (64 MiB). */
  maxSharedStringsBytes?: number
}

export interface JsonOptions {
  encoding?: string
  /** Dotted path to the record array, e.g. data.items. Default: the root. */
  records?: string
  /** NDJSON: one record per line. Default false. */
  lines?: boolean
}

export interface FlrColumn {
  name: string
  /** 1-based position of the first character. */
  start: number
  length: number
}

export interface FlrOptions {
  /** A WHATWG encoding label. Default utf-8. */
  encoding?: string
  /** newline (default): one record per line. none: blocks of `recordLength`. */
  recordSeparator?: 'newline' | 'none'
  /** Every record must be this long; required when there are no line breaks. */
  recordLength?: number
  /** Records skipped at the top. Default 0. */
  skipLines?: number
  /** Records skipped at the bottom. Default 0. */
  skipFooterLines?: number
  /** Only records carrying this marker are read. */
  include?: { start: number; length: number; equals: string }
  columns: FlrColumn[]
  /** A record too short for a column gives null instead of failing. Default false. */
  relaxLineLength?: boolean
  /** Values read as null, besides blank. Default ['']. */
  nullTokens?: string[]
}

export interface FileSourceConfigBase {
  path: string
  /** Stream name. Default: the source id. */
  stream?: string
  fields?: Record<string, FieldSpec>
  /** Output field → expression; the record then holds only these fields. */
  fieldMap?: FieldMap
  /** Default fail. */
  onError?: 'fail' | 'reject'
  /** Default 100. */
  maxRejects?: number
  /** Default 1000. */
  batchSize?: number
  /** Default true. */
  retainRaw?: boolean
  schema?: SchemaConfig
  key?: KeyConfig
}

export interface CsvConfig extends FileSourceConfigBase {
  options?: CsvOptions
}
export interface XlsxConfig extends FileSourceConfigBase {
  options?: XlsxOptions
}
export interface FlrConfig extends FileSourceConfigBase {
  options: FlrOptions
}
export interface JsonConfig extends FileSourceConfigBase {
  options?: JsonOptions
}

export interface XmlOptions {
  /** Default: the file's XML declaration or BOM, else utf-8. */
  encoding?: string
  /** Element path from the root, root included: Orders/Order. */
  records: string
  /** Paths, relative to the record, of elements that may repeat. */
  arrays?: string[]
  /** Default ['']. */
  nullTokens?: string[]
  /** Default 16777216 (16 MiB). */
  maxRecordBytes?: number
}

export interface XmlConfig extends FileSourceConfigBase {
  options: XmlOptions
}

export interface PdfColumn {
  name: string
  /** Left edge, in points from the left of the page. */
  from: number
  /** Right edge. */
  to: number
}

export interface PdfOptions {
  /** all (default), a page number, or a list such as 1,3-5. */
  pages?: string | number
  /** The line that starts the table; `repeats` (default true) says it is printed on every table page. */
  header?: { required: string[]; repeats?: boolean }
  columns: PdfColumn[]
  /** A line with a value in this column starts a new record; other lines continue the record above. */
  rowAnchor?: string
  /** Regular expressions; a matching line is dropped. */
  ignoreLines?: string[]
  /** Regular expression; the table on a page ends before the first matching line. */
  endBefore?: string
  /** Only lines between these distances from the top of the page are read. */
  area?: { top: number; bottom: number }
  /** Default 2. */
  lineTolerance?: number
  /** Default ['']. */
  nullTokens?: string[]
  /** Default 67108864 (64 MiB). */
  maxBytes?: number
}

export interface PdfConfig extends FileSourceConfigBase {
  options: PdfOptions
}

export const validateCsvConfig = compileValidator<CsvConfig>(csvConfigSchema)
export const validateXlsxConfig = compileValidator<XlsxConfig>(xlsxConfigSchema)
export const validateJsonConfig = compileValidator<JsonConfig>(jsonConfigSchema)
export const validateFlrConfig = compileValidator<FlrConfig>(flrConfigSchema)
export const validateXmlConfig = compileValidator<XmlConfig>(xmlConfigSchema)
export const validatePdfConfig = compileValidator<PdfConfig>(pdfConfigSchema)
