// @portara-io/connector-files — the source file engine: CSV, XLSX, JSON/NDJSON, fixed-length records.
export * from './config.js'
export * from './errors.js'
export {
  csvConfigSchema,
  csvManifest,
  flrConfigSchema,
  flrManifest,
  jsonConfigSchema,
  jsonManifest,
  pdfConfigSchema,
  pdfManifest,
  xlsxConfigSchema,
  xlsxManifest,
  xmlConfigSchema,
  xmlManifest,
} from './manifest.js'
export {
  createFileEngine,
  csvEngine,
  csvProfile,
  flrEngine,
  flrProfile,
  GENERIC_FORMATS,
  genericPlan,
  genericStreamPlan,
  jsonEngine,
  jsonProfile,
  parsePages,
  pdfEngine,
  pdfProfile,
  xlsxEngine,
  xlsxProfile,
  xmlEngine,
  xmlProfile,
} from './engine.js'
export type { FileEngineModule, FileProfile, FileSourceEngine, GenericFormat } from './engine.js'
export { compileFieldMap } from './map/compile.js'
export type { FieldMapOptions, MapRow } from './map/compile.js'
export { fieldMapDefs, fieldMapProperty } from './map/schema.js'
export type { Expression, FieldMap, Scalar } from './map/spec.js'
export type { PlanExtras } from './engine.js'
export { FileReader, zeroFileStats } from './reader.js'
export type { Counters, FileStats } from './reader.js'
export type {
  FileReadPlan,
  FileRef,
  FileStreamPlan,
  FormatSpec,
  HeaderSpec,
  RawRecord,
  TabularFormatBase,
} from './plan.js'
export { defaultFileDeps, type FileDeps, resolveFiles } from './files/resolve.js'
export { Watermark } from './files/watermark.js'
export { applyFields, convert } from './fields/parse.js'
export {
  decimalFromNumber,
  negateDecimal,
  parseDecimalText,
  parseImpliedDecimal,
  separatorsFor,
} from './fields/decimal.js'
export { compilePattern, excelSerialToIso, parseDate, parseDateTime } from './fields/date.js'
export { type Row, tabularRecords } from './formats/tabular.js'
export { csvRows } from './formats/csv.js'
export { xlsxRows } from './formats/xlsx.js'
export { jsonRecords } from './formats/json.js'
export { flrRecords } from './formats/flr.js'
export { type PdfPage, pdfPages, pdfRecords } from './formats/pdf.js'
export {
  groupLines,
  type PdfLine,
  type PdfRow,
  PdfTable,
  type TextItem,
} from './formats/pdf-layout.js'
export { xmlDeclaredEncoding, xmlRecords } from './formats/xml.js'
export { decodeStream } from './decode.js'
export { classify, type InferredType, widen } from './infer/lattice.js'
export {
  type ColumnSummary,
  emptySummary,
  mergeSummary,
  observe,
  summarize,
  toJsonSchema,
} from './infer/summary.js'
export { RejectsWriter } from './rejects.js'
export { detectFileConfig } from './detect/detect.js'
export type { DetectedType, Detection, DetectOptions, Finding, Question } from './detect/detect.js'
export { listSheets, type SheetInfo } from './formats/xlsx.js'
export { csvDestination } from './destinations/csv.js'
export { jsonDestination } from './destinations/json.js'
export { ndjsonDestination } from './destinations/ndjson.js'
export type { FileTargetConfig } from './destinations/shared.js'
