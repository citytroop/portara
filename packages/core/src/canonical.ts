import type { JsonValue } from './types/json.js'

/**
 * Convert any value into a canonical JSON value:
 * - object keys sorted (recursively), array order preserved
 * - `undefined` properties dropped (array holes become null)
 * - Date → ISO-8601 string, bigint → decimal string
 * - NaN / ±Infinity → null
 * - objects with `toJSON()` are serialized through it
 */
export function canonicalize(value: unknown): JsonValue {
  if (value === null || value === undefined) return null
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return value
    case 'number':
      return Number.isFinite(value) ? value : null
    case 'bigint':
      return value.toString()
    case 'symbol':
    case 'function':
      return null
    default:
      break
  }
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString()
  if (Array.isArray(value)) return value.map((v) => canonicalize(v))
  if (typeof (value as { toJSON?: unknown }).toJSON === 'function') {
    return canonicalize((value as { toJSON: () => unknown }).toJSON())
  }
  const source = value as Record<string, unknown>
  const out: Record<string, JsonValue> = {}
  for (const key of Object.keys(source).sort()) {
    const v = source[key]
    if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue
    out[key] = canonicalize(v)
  }
  return out
}

/** Deterministic JSON text: same content → same string, regardless of key order. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value))
}
