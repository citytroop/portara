// @portara-io/core — the engine contract.
// Types
export type { JsonArray, JsonObject, JsonPrimitive, JsonSchema, JsonValue } from './types/json.js'
export { CURSOR_KINDS, NO_CURSOR } from './types/cursor.js'
export type { Cursor, CursorKind } from './types/cursor.js'
export type { RowEnvelope, RowMeta } from './types/row.js'
export type { SourceBatch, StreamDescriptor } from './types/stream.js'
export type { EngineContext, Logger, SourceEngine, SourceEngineModule } from './types/engine.js'
export { isPortaraPlugin, PLUGIN_API_VERSION } from './types/plugin.js'
export type { PortaraPlugin } from './types/plugin.js'
export { ERROR_CODES, errorCode } from './errors.js'
export type { AuthFlow, AuthIo, AuthStatus } from './types/auth.js'
export type {
  ConnectorCapabilities,
  ConnectorManifest,
  ManifestExample,
  StrategyDescriptor,
} from './types/manifest.js'
export type {
  DetectedType,
  Detection,
  DetectionFinding,
  DetectionQuestion,
} from './types/detection.js'
export type {
  ProfileField,
  ProfileStream,
  SamplesDocument,
  SourceProfile,
  TextLook,
} from './types/profile.js'
export type {
  ErrorClass,
  RowFailure,
  TransformResult,
  TransformStep,
  TransformStepDescriptor,
} from './types/transform.js'
export type {
  ColumnKind,
  DestinationConnector,
  DestinationEngineModule,
  SchemaDiff,
  WriteDisposition,
  WriteResult,
} from './types/destination.js'
export {
  assertMergeKeys,
  columnKindOf,
  columnSchemaOf,
  DestinationConfigError,
  DestinationWriteError,
  KEY_COLUMN,
} from './types/destination.js'

// Canonical JSON + idempotency keys + ids
export { canonicalize, canonicalJson } from './canonical.js'
export {
  contentHashKey,
  MissingKeyFieldError,
  naturalKey,
  newBatchId,
  newRunId,
  sha256Hex,
} from './idempotency.js'
export { KeyComputer } from './keys.js'
export type { KeyStrategy } from './keys.js'

// Logger
export { jsonLogger, noopLogger } from './logger.js'

// Rejects file (<workDir>/rejects/<runId>/<streamId>.ndjson)
export { RejectsWriter } from './rejects.js'

// NDJSON debug sink / staging format
export {
  isNdjsonRecord,
  NDJSON_FORMAT,
  NDJSON_FORMAT_VERSION,
  NDJSON_RECORD_TYPES,
} from './ndjson/records.js'
export type {
  BatchRecord,
  EndRecord,
  HeaderRecord,
  FailedRecord,
  NdjsonRecord,
  RowRecord,
} from './ndjson/records.js'
export { NdjsonSink, writeSourceToNdjson } from './ndjson/sink.js'
export type { CheckpointInput, HeaderInput, WriteSourceOptions } from './ndjson/sink.js'
export {
  collectNdjson,
  NdjsonParseError,
  NdjsonTruncatedError,
  readNdjson,
  readNdjsonLines,
} from './ndjson/reader.js'
export type { CollectedNdjson, CollectOptions } from './ndjson/reader.js'

// JSON Schemas + validators
export {
  compileValidator,
  schemas,
  toIssues,
  validateManifest,
  validateNdjsonRecord,
  validatePipelineConfig,
  validateRowEnvelope,
  validateSourceProfile,
} from './schemas.js'
export type { ValidationIssue, ValidationResult } from './schemas.js'

// Pipeline config loading
export { escapePointer, interpolateEnv } from './config/interpolate.js'
export type { InterpolateResult } from './config/interpolate.js'
export { sourceEngineConfig } from './config/engine-config.js'
export { targetEngineConfig } from './config/target-config.js'
export { loadPipelineConfig } from './config/load.js'
export type { LoadOptions } from './config/load.js'
export type { ConnectorBlock, PipelineConfig, TargetBlock, WriteConfig } from './config/types.js'

// Run state machine (table only)
export {
  canTransition,
  isTerminalRunState,
  RUN_KINDS,
  RUN_STATES,
  RUN_TRANSITIONS,
  TERMINAL_RUN_STATES,
} from './run-state.js'
export type { RunKind, RunState } from './run-state.js'

// Locale-aware field parsing (file-engine fields and transform casts share it)
export { compilePattern, parseDate, parseDateTime, excelSerialToIso } from './parse/date.js'
export type { CompiledPattern } from './parse/date.js'
export {
  DECIMAL_LOCALES,
  decimalFromNumber,
  negateDecimal,
  parseDecimalText,
  parseImpliedDecimal,
} from './parse/decimal.js'
export type { DecimalOptions } from './parse/decimal.js'
