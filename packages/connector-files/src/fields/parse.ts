import type { JsonObject, JsonValue } from '@portara-io/core'

import type { FieldSpec } from '../config.js'
import type { ParseFailure } from '../errors.js'
import type { RawRecord } from '../plan.js'

import { type CompiledPattern, compilePattern, parseDate, parseDateTime } from './date.js'
import {
  decimalFromNumber,
  parseDecimalText,
  parseImpliedDecimal,
  separatorsFor,
} from './decimal.js'

const TRUE = ['true', 'yes', 'y', '1']
const FALSE = ['false', 'no', 'n', '0']
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/
const MAX_SAFE = Number.MAX_SAFE_INTEGER
const OUT_OF_RANGE = 'integer outside ±(2^53 − 1); declare it as string or decimal'

type Result = { ok: true; value: JsonValue } | { ok: false; reason: string }

const patterns = new Map<string, CompiledPattern>()
function pattern(p: string): CompiledPattern {
  let c = patterns.get(p)
  if (!c) patterns.set(p, (c = compilePattern(p)))
  return c
}

/** One value under one field spec. `null` passes through for every type. */
export function convert(value: JsonValue, spec: FieldSpec): Result {
  if (value === null) return { ok: true, value: null }
  switch (spec.type) {
    case 'string':
      return { ok: true, value: typeof value === 'string' ? value : String(value) }
    case 'integer': {
      if (typeof value === 'number') {
        if (!Number.isInteger(value)) return { ok: false, reason: 'not an integer' }
        return Math.abs(value) <= MAX_SAFE
          ? { ok: true, value }
          : { ok: false, reason: OUT_OF_RANGE }
      }
      if (typeof value !== 'string' || !/^\s*[+-]?\d+\s*$/.test(value)) {
        return { ok: false, reason: 'not an integer' }
      }
      const big = BigInt(value.trim().replace(/^\+/, ''))
      if (big > BigInt(MAX_SAFE) || big < -BigInt(MAX_SAFE)) {
        return { ok: false, reason: OUT_OF_RANGE }
      }
      return { ok: true, value: Number(big) }
    }
    case 'number': {
      const n =
        typeof value === 'number'
          ? value
          : typeof value === 'string' && value.trim() !== ''
            ? Number(value)
            : Number.NaN
      return Number.isFinite(n) ? { ok: true, value: n } : { ok: false, reason: 'not a number' }
    }
    case 'decimal': {
      const opts = separatorsFor(spec)
      if (spec.impliedDecimals !== undefined) {
        const digits =
          typeof value === 'string'
            ? value
            : typeof value === 'number' && Number.isInteger(value)
              ? String(value)
              : undefined
        const d =
          digits === undefined
            ? undefined
            : parseImpliedDecimal(digits, spec.impliedDecimals, opts.scale)
        return d === undefined
          ? { ok: false, reason: `not digits with ${spec.impliedDecimals} implied decimals` }
          : { ok: true, value: d }
      }
      if (typeof value === 'number')
        return { ok: true, value: decimalFromNumber(value, opts.scale) }
      const d = typeof value === 'string' ? parseDecimalText(value, opts) : undefined
      return d === undefined
        ? { ok: false, reason: `not a decimal (separator "${opts.decimalSeparator}")` }
        : { ok: true, value: d }
    }
    case 'boolean': {
      if (typeof value === 'boolean') return { ok: true, value }
      const s = typeof value === 'string' ? value.trim().toLowerCase() : String(value)
      if ((spec.trueTokens ?? TRUE).some((t) => t.toLowerCase() === s)) {
        return { ok: true, value: true }
      }
      if ((spec.falseTokens ?? FALSE).some((t) => t.toLowerCase() === s)) {
        return { ok: true, value: false }
      }
      return { ok: false, reason: 'not a boolean' }
    }
    case 'date': {
      // An ISO date from a typed reader (an XLSX date cell) needs no pattern.
      if (typeof value === 'string' && ISO_DATE.test(value)) return { ok: true, value }
      const p = spec.pattern ?? 'yyyy-MM-dd'
      const d = typeof value === 'string' ? parseDate(value, pattern(p)) : undefined
      return d === undefined
        ? { ok: false, reason: `not a date matching ${p}` }
        : { ok: true, value: d }
    }
    case 'datetime': {
      if (typeof value === 'string' && ISO_DATETIME.test(value)) {
        return { ok: true, value: new Date(value).toISOString() }
      }
      if (spec.pattern === undefined) return { ok: false, reason: 'not an ISO-8601 datetime' }
      const d =
        typeof value === 'string'
          ? parseDateTime(value, pattern(spec.pattern), spec.timezone ?? 'UTC')
          : undefined
      return d === undefined
        ? { ok: false, reason: `not a datetime matching ${spec.pattern}` }
        : { ok: true, value: d }
    }
  }
}

/** The typed payload: declared columns converted, undeclared ones unchanged. Stops at the first failure. */
export function applyFields(
  raw: RawRecord,
  fields: Record<string, FieldSpec> | undefined,
  sparse = false,
): { ok: true; payload: JsonObject } | { ok: false; failure: ParseFailure } {
  const payload: JsonObject = { ...raw.values }
  if (fields === undefined) return { ok: true, payload }
  for (const [column, spec] of Object.entries(fields)) {
    if (!(column in raw.values)) {
      if (sparse) continue
      return {
        ok: false,
        failure: {
          file: raw.file.name,
          row: raw.row,
          column,
          reason: 'declared field is not a column of the file',
        },
      }
    }
    const r = convert(raw.values[column] as JsonValue, spec)
    if (!r.ok) {
      return { ok: false, failure: { file: raw.file.name, row: raw.row, column, reason: r.reason } }
    }
    payload[column] = r.value
  }
  return { ok: true, payload }
}
