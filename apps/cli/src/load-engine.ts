import {
  type JsonObject,
  loadPipelineConfig,
  type PipelineConfig,
  type SourceEngineModule,
  type ValidationIssue,
} from '@portara-io/core'
import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

import { engineConfigOf, unknownConnectorIssue } from './connector-config.js'
import { EXIT } from './exit-codes.js'
import { loadPlugins, type Registry } from './plugins/load.js'

export interface LoadedEngine {
  ok: true
  pipeline: PipelineConfig
  mod: SourceEngineModule<unknown>
  config: JsonObject
  /** The engines this pipeline can use: the built-ins plus its `plugins:`. */
  registry: Registry
}
export interface LoadFailure {
  ok: false
  code: number
  errors: ValidationIssue[]
}

/**
 * The registry a pipeline's commands resolve engines from: the built-ins plus the
 * packages its `plugins:` names, resolved next to the pipeline file.
 */
export function registryFor(
  pipeline: PipelineConfig,
  file: string,
): Promise<{ ok: true; registry: Registry } | { ok: false; errors: ValidationIssue[] }> {
  return loadPlugins(pipeline.plugins ?? [], dirname(resolve(file)))
}

/** Read, interpolate, validate a pipeline file and resolve its engine, with the exit code each failure maps to. */
export async function loadEngine(file: string): Promise<LoadedEngine | LoadFailure> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (err) {
    return {
      ok: false,
      code: EXIT.USAGE,
      errors: [
        { path: '', message: `cannot read ${file}: ${(err as Error).message}`, keyword: 'io' },
      ],
    }
  }
  return loadEngineFromText(text, file)
}

/**
 * `loadEngine` on pipeline text. The engine is resolved from `opts.registry` when
 * given (no plugins are loaded), else from the pipeline's own `plugins:`.
 */
export async function loadEngineFromText(
  text: string,
  filename: string,
  opts: { env?: Record<string, string | undefined>; registry?: Registry } = {},
): Promise<LoadedEngine | LoadFailure> {
  const loaded = loadPipelineConfig(text, {
    filename,
    ...(opts.env === undefined ? {} : { env: opts.env }),
  })
  if (!loaded.ok) return { ok: false, code: EXIT.INVALID, errors: loaded.errors }
  let registry = opts.registry
  if (registry === undefined) {
    const plugins = await registryFor(loaded.value, filename)
    if (!plugins.ok) return { ok: false, code: EXIT.INVALID, errors: plugins.errors }
    registry = plugins.registry
  }
  const mod = registry.findConnector(loaded.value.source.type)
  if (!mod)
    return {
      ok: false,
      code: EXIT.INVALID,
      errors: [unknownConnectorIssue(loaded.value.source.type, 'this build cannot run it')],
    }
  const configured = engineConfigOf(mod, loaded.value)
  if (!configured.ok) return { ok: false, code: EXIT.INVALID, errors: configured.errors }
  return { ok: true, pipeline: loaded.value, mod, config: configured.value, registry }
}
