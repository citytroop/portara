import { parse as parseYaml } from 'yaml'

import type { JsonValue } from '../types/json.js'
import type { PipelineConfig } from './types.js'

import { validatePipelineConfig, type ValidationResult } from '../schemas.js'
import { interpolateEnv } from './interpolate.js'

export interface LoadOptions {
  /** Defaults to process.env. */
  env?: Record<string, string | undefined>
  /** Used in messages only. */
  filename?: string
}

/**
 * YAML text → `${env.*}` interpolation → JSON Schema validation (with defaults applied).
 * Never throws for bad input: every failure is a pointer-addressed issue.
 */
export function loadPipelineConfig(
  text: string,
  opts: LoadOptions = {},
): ValidationResult<PipelineConfig> {
  let doc: unknown
  try {
    doc = parseYaml(text)
  } catch (err) {
    let message = `YAML: ${(err as Error).message}`
    // `{ connection: ${env.X} }` — the `{` of the reference opens a nested flow mapping.
    if (/flow-map/i.test(message) && text.includes('${env.')) {
      message += ' (hint: quote "${env.NAME}" values inside { } flow mappings)'
    }
    return { ok: false, errors: [{ path: '', message, keyword: 'yaml' }] }
  }
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
    return {
      ok: false,
      errors: [{ path: '', message: 'pipeline file must be a YAML mapping', keyword: 'yaml' }],
    }
  }
  const { value, errors } = interpolateEnv(doc as JsonValue, opts.env ?? process.env)
  if (errors.length > 0) return { ok: false, errors }
  return validatePipelineConfig(value)
}
