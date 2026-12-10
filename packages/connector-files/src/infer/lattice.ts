import type { JsonValue } from '@portara-io/core'

import { compilePattern, parseDate } from '../fields/date.js'
import { parseDecimalText } from '../fields/decimal.js'

export type InferredType =
  'null' | 'boolean' | 'integer' | 'decimal' | 'date' | 'datetime' | 'string'

/** Parents in the lattice; `string` is the top. */
const PARENT: Record<InferredType, InferredType | undefined> = {
  null: undefined,
  boolean: 'string',
  integer: 'decimal',
  decimal: 'string',
  date: 'datetime',
  datetime: 'string',
  string: undefined,
}

function ancestors(t: InferredType): InferredType[] {
  const out: InferredType[] = [t]
  for (let p = PARENT[t]; p !== undefined; p = PARENT[p]) out.push(p)
  return out
}

export function widen(a: InferredType, b: InferredType): InferredType {
  if (a === 'null') return b
  if (b === 'null') return a
  const bs = ancestors(b)
  return ancestors(a).find((x) => bs.includes(x)) ?? 'string'
}

/** Candidate date patterns tried on text. */
export const DATE_PATTERNS = [
  'yyyy-MM-dd',
  'dd/MM/yyyy',
  'MM/dd/yyyy',
  'yyyy/MM/dd',
  'dd.MM.yyyy',
  'dd-MM-yyyy',
].map((p) => ({ p, c: compilePattern(p) }))
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?$/
const BOOL = new Set(['true', 'false', 'yes', 'no', 'y', 'n'])

const NONE: string[] = []

/** Every type a value satisfies, narrowest first, plus the date patterns that fit a text value. */
export function classify(value: JsonValue): { types: InferredType[]; datePatterns: string[] } {
  if (value === null) return { types: ['null'], datePatterns: NONE }
  if (typeof value === 'boolean') return { types: ['boolean', 'string'], datePatterns: NONE }
  if (typeof value === 'number') {
    return {
      types: Number.isInteger(value) ? ['integer', 'decimal', 'string'] : ['decimal', 'string'],
      datePatterns: NONE,
    }
  }
  if (typeof value !== 'string') return { types: ['string'], datePatterns: NONE }
  const s = value.trim()
  if (BOOL.has(s.toLowerCase())) return { types: ['boolean', 'string'], datePatterns: NONE }
  if (/^[+-]?\d+$/.test(s)) {
    // `007` and 16+ digit strings are identifiers: typing them as integers
    // would mangle them (and their keys), so they classify as text only.
    const digits = s.replace(/^[+-]/, '')
    const identifier = (digits.length > 1 && digits.startsWith('0')) || digits.length > 15
    return identifier
      ? { types: ['string'], datePatterns: NONE }
      : { types: ['integer', 'decimal', 'string'], datePatterns: NONE }
  }
  if (parseDecimalText(s, { decimalSeparator: '.' }) !== undefined) {
    return { types: ['decimal', 'string'], datePatterns: NONE }
  }
  const datePatterns = DATE_PATTERNS.filter(({ c }) => parseDate(s, c) !== undefined).map(
    ({ p }) => p,
  )
  if (datePatterns.length > 0) return { types: ['date', 'datetime', 'string'], datePatterns }
  if (ISO_DATETIME.test(s)) return { types: ['datetime', 'string'], datePatterns: NONE }
  return { types: ['string'], datePatterns: NONE }
}
