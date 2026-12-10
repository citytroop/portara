import { loadPipelineConfig, type PipelineConfig, type ValidationIssue } from '@portara-io/core'
import { checkTransforms } from '@portara-io/transform'
import { readFile } from 'node:fs/promises'

import {
  destinationConfigOf,
  engineConfigOf,
  unknownConnectorIssue,
  unknownDestinationIssue,
  writeModeIssue,
} from '../connector-config.js'
import { EXIT } from '../exit-codes.js'
import { registryFor } from '../load-engine.js'
import { emit, setExit } from '../output.js'
import { builtinRegistry, type LoadedPlugin, type Registry } from '../plugins/load.js'

export interface ValidateOptions {
  json?: boolean
}

export interface ValidateReport {
  ok: boolean
  pipeline?: string
  mode?: string
  source?: { id: string; type: string }
  target?: { id: string; type: string }
  /** The plugins the pipeline's `plugins:` loaded, when every one loaded. */
  plugins?: LoadedPlugin[]
  errors?: ValidationIssue[]
  /** Non-fatal notes. An unregistered `source.type`/`target.type` is an error, not a warning. */
  warnings?: ValidationIssue[]
}

/**
 * The connector-level half of `validate`: the engine's own YAML against the
 * manifest's `configSchema`. An unregistered `source.type` or `target.type` is an
 * error (exit 3): a recipe this build cannot run does not validate (ADR-0005).
 * `warnings` stays for future non-fatal notes; nothing produces one today.
 */
export function validateConnectorConfig(
  pipeline: PipelineConfig,
  registry: Registry,
): {
  errors: ValidationIssue[]
  warnings: ValidationIssue[]
} {
  const errors: ValidationIssue[] = []
  const warnings: ValidationIssue[] = []
  const mod = registry.findConnector(pipeline.source.type)
  if (!mod) {
    errors.push(unknownConnectorIssue(pipeline.source.type, 'this build cannot run it'))
  } else {
    const res = engineConfigOf(mod, pipeline)
    if (!res.ok) errors.push(...res.errors)
  }
  if (pipeline.target) {
    const dest = registry.findDestination(pipeline.target.type)
    if (!dest) {
      errors.push(unknownDestinationIssue(pipeline.target.type, 'this build cannot run it'))
    } else {
      const res = destinationConfigOf(dest, pipeline)
      if (!res.ok) errors.push(...res.errors)
      const modeIssue = writeModeIssue(dest, pipeline)
      if (modeIssue) errors.push(modeIssue)
    }
  }
  return { errors, warnings }
}

/** `portara validate <pipeline.yml>` — schema + env + connector-manifest check with JSON-pointer errors. */
export async function validateCommand(file: string, opts: ValidateOptions): Promise<void> {
  const json = opts.json ?? false
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (err) {
    const report: ValidateReport = {
      ok: false,
      errors: [
        { path: '', message: `cannot read ${file}: ${(err as Error).message}`, keyword: 'io' },
      ],
    }
    emit(json, report, () => formatErrors(file, report.errors ?? []))
    setExit(EXIT.USAGE)
    return
  }

  const res = loadPipelineConfig(text, { filename: file })
  if (!res.ok) {
    const report: ValidateReport = { ok: false, errors: res.errors }
    emit(json, report, () => formatErrors(file, res.errors))
    setExit(EXIT.INVALID)
    return
  }

  const { value } = res
  // A plugin that fails to load still lets the connector checks run, against the
  // built-ins, so every problem shows at once. Its engines are missing then, so an
  // unknown type is not reported on top: fixing the plugin line may be all it takes.
  const plugins = await registryFor(value, file)
  const checked = validateConnectorConfig(value, plugins.ok ? plugins.registry : builtinRegistry())
  const { warnings } = checked
  const errors = plugins.ok
    ? checked.errors
    : [...plugins.errors, ...checked.errors.filter((e) => !isUnknownType(e))]
  if (errors.length > 0) {
    const report: ValidateReport = { ok: false, errors }
    emit(json, report, () => formatErrors(file, errors))
    setExit(EXIT.INVALID)
    return
  }

  const transformErrors = checkTransforms(value.transforms ?? [])
  if (transformErrors.length > 0) {
    const report: ValidateReport = { ok: false, errors: transformErrors }
    emit(json, report, () => formatErrors(file, transformErrors))
    setExit(EXIT.INVALID)
    return
  }

  const report: ValidateReport = {
    ok: true,
    pipeline: value.pipeline,
    mode: value.mode,
    source: { id: value.source.id, type: value.source.type },
  }
  if (value.target) report.target = { id: value.target.id, type: value.target.type }
  if (plugins.ok && plugins.registry.plugins.length > 0) report.plugins = plugins.registry.plugins
  if (warnings.length > 0) report.warnings = warnings
  emit(json, report, () => {
    const target = report.target ? ` → ${report.target.type}:${report.target.id}` : ''
    const notes = warnings.map((w) => `\n  ! ${w.path}  ${w.message}`).join('')
    return `✔ ${file}: pipeline ${report.pipeline} (${report.mode}) ${report.source?.type}:${report.source?.id}${target}${notes}`
  })
  setExit(EXIT.OK)
}

/** The issue `unknownConnectorIssue` / `unknownDestinationIssue` produce. */
function isUnknownType(e: ValidationIssue): boolean {
  return (
    (e.path === '/source/type' && e.keyword === 'connector') ||
    (e.path === '/target/type' && e.keyword === 'destination')
  )
}

function formatErrors(file: string, errors: ValidationIssue[]): string {
  const lines = errors.map((e) => `  ${e.path || '/'}  ${e.message}`)
  return `✖ ${file}: ${errors.length} problem${errors.length === 1 ? '' : 's'}\n${lines.join('\n')}`
}
