import type { ValidationIssue } from '../schemas.js'
import type { JsonValue } from '../types/json.js'

const ENV_REF = /\$\{env\.([A-Za-z_][A-Za-z0-9_]*)\}/g

export interface InterpolateResult {
  value: JsonValue
  errors: ValidationIssue[]
}

/**
 * Replace every `${env.NAME}` inside string values with `env.NAME`.
 * The only templating pipeline YAML supports — no logic in YAML.
 * Missing variables are reported by JSON pointer and the text is left intact.
 */
export function interpolateEnv(
  value: JsonValue,
  env: Record<string, string | undefined>,
): InterpolateResult {
  const errors: ValidationIssue[] = []
  const walk = (v: JsonValue, path: string): JsonValue => {
    if (typeof v === 'string') {
      return v.replace(ENV_REF, (match, name: string) => {
        const found = env[name]
        if (found === undefined) {
          errors.push({ path, message: `env var ${name} is not set`, keyword: 'env' })
          return match
        }
        return found
      })
    }
    if (Array.isArray(v)) return v.map((item, i) => walk(item, `${path}/${i}`))
    if (v !== null && typeof v === 'object') {
      const out: Record<string, JsonValue> = {}
      for (const [k, item] of Object.entries(v)) out[k] = walk(item, `${path}/${escapePointer(k)}`)
      return out
    }
    return v
  }
  return { value: walk(value, ''), errors }
}

/** RFC 6901 escaping for a pointer segment. */
export function escapePointer(segment: string): string {
  return segment.replace(/~/g, '~0').replace(/\//g, '~1')
}
