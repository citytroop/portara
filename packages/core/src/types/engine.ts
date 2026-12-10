import type { AuthFlow } from './auth.js'
import type { Cursor } from './cursor.js'
import type { JsonObject } from './json.js'
import type { ConnectorManifest } from './manifest.js'
import type { SourceBatch, StreamDescriptor } from './stream.js'

export interface Logger {
  debug(msg: string, fields?: JsonObject): void
  info(msg: string, fields?: JsonObject): void
  warn(msg: string, fields?: JsonObject): void
  error(msg: string, fields?: JsonObject): void
}

/** Everything an engine needs from its caller (CLI, binder, or test harness). */
export interface EngineContext {
  /** ULID of this extraction run; copied into every RowMeta. */
  runId: string
  /** The `source.id` from YAML; copied into every RowMeta. */
  sourceId: string
  /** Absolute path of the project-local `.portara/` directory (caches, auth sessions). */
  workDir: string
  now(): Date
  logger: Logger
}

/** A configured, ready-to-read source engine instance. */
export interface SourceEngine<P extends JsonObject = JsonObject> {
  discover(): Promise<StreamDescriptor[]>
  /** Read a stream from the beginning, or resume after `cursor` (with the engine's overlap policy). */
  read(stream: StreamDescriptor, cursor?: Cursor): AsyncIterable<SourceBatch<P>>
  close?(): Promise<void>
}

/**
 * What an engine package exports: its static manifest and a factory.
 * `config` is the engine's own YAML block, already validated against
 * `manifest.configSchema` by the caller.
 */
export interface SourceEngineModule<C = unknown, P extends JsonObject = JsonObject> {
  manifest: ConnectorManifest
  create(config: C, ctx: EngineContext): SourceEngine<P> | Promise<SourceEngine<P>>
  /** The engine's interactive credential/consent step, when it has one (e.g. OAuth, a provider's consent). */
  auth?: AuthFlow<C>
}
