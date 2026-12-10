import {
  compileValidator,
  type ConnectorManifest,
  type DestinationEngineModule,
  type JsonObject,
  type PipelineConfig,
  type SourceEngineModule,
  sourceEngineConfig,
  targetEngineConfig,
  type ValidationIssue,
  type ValidationResult,
} from '@portara-io/core'

/**
 * Compiling a manifest schema is not free, and one run validates the same engine
 * repeatedly. Keyed by the manifest object, not its id: with plugins an id is
 * unique per registry, not per process.
 */
const validators = new WeakMap<
  ConnectorManifest,
  (input: unknown) => ValidationResult<JsonObject>
>()

function validatorFor(
  manifest: ConnectorManifest,
): (input: unknown) => ValidationResult<JsonObject> {
  let validate = validators.get(manifest)
  if (!validate) {
    validate = compileValidator<JsonObject>(manifest.configSchema)
    validators.set(manifest, validate)
  }
  return validate
}

/** `path` is (or starts with) `/${segment}`, as a whole JSON-pointer segment — not merely a string prefix. */
function isOrUnder(path: string, segment: string): boolean {
  const root = `/${segment}`
  return path === root || path.startsWith(`${root}/`)
}

/**
 * Connector-config issue paths, mapped back onto the pipeline document: the
 * folded `incremental`/`key`/`schema` blocks live at the pipeline root, everything else
 * came out of the `source:` block. Matched on whole path segments — `/key`
 * covers `/key/fields`, but never `/keyFields` (a real `rest` config property).
 */
export function pipelinePath(path: string): string {
  return isOrUnder(path, 'incremental') || isOrUnder(path, 'key') || isOrUnder(path, 'schema')
    ? path
    : `/source${path}`
}

/**
 * The engine's own config (the `source:` block minus id/type, with `incremental:`
 * and `key:` folded in), validated against the manifest's `configSchema`.
 * On success the value carries the schema's defaults — it is what `create()` gets.
 */
export function engineConfigOf(
  mod: SourceEngineModule<unknown>,
  pipeline: PipelineConfig,
): ValidationResult<JsonObject> {
  const res = validatorFor(mod.manifest)(sourceEngineConfig(pipeline, mod.manifest))
  if (res.ok) return res
  return { ok: false, errors: res.errors.map((e) => ({ ...e, path: pipelinePath(e.path) })) }
}

/** What an unknown-type message adds: the engine may live in a package the pipeline does not list. */
const PLUGIN_HINT = 'If it comes from a package, add it under plugins:'

/** The issue an unregistered `source.type` produces; every command reports it as an error (exit 3). */
export function unknownConnectorIssue(type: string, detail: string): ValidationIssue {
  return {
    path: '/source/type',
    message: `no registered connector "${type}"; ${detail}. ${PLUGIN_HINT}`,
    keyword: 'connector',
  }
}

/** Destination-config issue paths: everything came out of the `target:` block. */
export function targetPath(path: string): string {
  return `/target${path}`
}

/**
 * The destination's own config (the `target:` block minus id/type/write/ddl),
 * validated against the manifest's `configSchema`; issues are mapped under `/target`.
 */
export function destinationConfigOf(
  mod: DestinationEngineModule<unknown>,
  pipeline: PipelineConfig,
): ValidationResult<JsonObject> {
  const res = validatorFor(mod.manifest)(targetEngineConfig(pipeline))
  if (res.ok) return res
  return { ok: false, errors: res.errors.map((e) => ({ ...e, path: targetPath(e.path) })) }
}

/** The issue an unregistered `target.type` produces; an error (exit 3) in `validate` and `load`. */
export function unknownDestinationIssue(type: string, detail: string): ValidationIssue {
  return {
    path: '/target/type',
    message: `no registered destination "${type}"; ${detail}. ${PLUGIN_HINT}`,
    keyword: 'destination',
  }
}

/** `write.mode` the destination's manifest does not list, or `undefined` when it is fine. */
export function writeModeIssue(
  mod: DestinationEngineModule<unknown>,
  pipeline: PipelineConfig,
): ValidationIssue | undefined {
  const mode = pipeline.target?.write?.mode ?? 'merge'
  const modes = mod.manifest.capabilities.writeModes
  if (modes === undefined || modes.includes(mode)) return undefined
  return {
    path: '/target/write/mode',
    message: `target type ${mod.manifest.id} does not support ${mode} (writeModes: ${modes.join(', ')})`,
    keyword: 'writeModes',
  }
}
