import type { JsonSchema, JsonValue } from '@portara-io/core'

import type { FieldSpec } from '../config.js'

import { classify, type InferredType } from './lattice.js'

const TYPES: InferredType[] = [
  'null',
  'boolean',
  'integer',
  'decimal',
  'date',
  'datetime',
  'string',
]

export interface ColumnSummary {
  count: number
  nulls: number
  /** Non-null values that satisfy each type. `string` equals `count - nulls`. */
  candidates: Record<InferredType, number>
  /** Date values fitting each pattern. */
  patterns: Record<string, number>
}

export function emptySummary(): ColumnSummary {
  return {
    count: 0,
    nulls: 0,
    candidates: { null: 0, boolean: 0, integer: 0, decimal: 0, date: 0, datetime: 0, string: 0 },
    patterns: {},
  }
}

export function observe(s: ColumnSummary, value: JsonValue): void {
  s.count++
  const { types, datePatterns } = classify(value)
  if (types[0] === 'null') {
    s.nulls++
    return
  }
  for (const t of types) s.candidates[t]++
  for (const p of datePatterns) s.patterns[p] = (s.patterns[p] ?? 0) + 1
}

const sortedEntries = (o: Record<string, number>): Record<string, number> =>
  Object.fromEntries(Object.entries(o).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)))

/** The monoid: sums of counts. Pattern keys are kept sorted so equal summaries compare equal. */
export function mergeSummary(a: ColumnSummary, b: ColumnSummary): ColumnSummary {
  const out = emptySummary()
  out.count = a.count + b.count
  out.nulls = a.nulls + b.nulls
  for (const t of TYPES) out.candidates[t] = a.candidates[t] + b.candidates[t]
  const patterns: Record<string, number> = {}
  for (const src of [a, b]) {
    for (const [p, n] of Object.entries(src.patterns)) patterns[p] = (patterns[p] ?? 0) + n
  }
  out.patterns = sortedEntries(patterns)
  return out
}

export interface Summarized {
  type: InferredType
  dominant: InferredType
  confidence: number
  ambiguous: boolean
  patterns: string[]
}

export function summarize(s: ColumnSummary): Summarized {
  const nonNull = s.count - s.nulls
  if (nonNull === 0) {
    return { type: 'null', dominant: 'null', confidence: 1, ambiguous: false, patterns: [] }
  }
  const order = TYPES.filter((t) => t !== 'null')
  const type = order.find((t) => s.candidates[t] === nonNull) ?? 'string'
  // `string` satisfies everything, so it only counts as dominant when no
  // narrower type holds at least half of the non-null values; ties go to the
  // narrowest type, so 998 integers and two "N/A" report integer at 0.998.
  let dominant: InferredType = 'string'
  let best = -1
  for (const t of order) {
    if (t === 'string') break
    if (s.candidates[t] * 2 >= nonNull && s.candidates[t] > best) {
      best = s.candidates[t]
      dominant = t
    }
  }
  if (dominant === 'string') best = nonNull
  const dateValues = s.candidates['date']
  const patterns = Object.entries(s.patterns)
    .filter(([, n]) => n === dateValues && dateValues > 0)
    .map(([p]) => p)
    .sort()
  return { type, dominant, confidence: best / nonNull, ambiguous: patterns.length > 1, patterns }
}

const JSON_TYPE: Record<InferredType, { type: string; format?: string }> = {
  null: { type: 'null' },
  boolean: { type: 'boolean' },
  integer: { type: 'integer' },
  decimal: { type: 'string', format: 'decimal' },
  date: { type: 'string', format: 'date' },
  datetime: { type: 'string', format: 'date-time' },
  string: { type: 'string' },
}
const DECLARED: Record<FieldSpec['type'], { type: string; format?: string }> = {
  string: { type: 'string' },
  integer: { type: 'integer' },
  number: { type: 'number' },
  decimal: { type: 'string', format: 'decimal' },
  boolean: { type: 'boolean' },
  date: { type: 'string', format: 'date' },
  datetime: { type: 'string', format: 'date-time' },
}

/** The stream schema: declared fields as declared, sampled columns with their inferred type and an `x-portara` block. */
export function toJsonSchema(
  columns: Record<string, ColumnSummary>,
  declared: Record<string, FieldSpec> | undefined = undefined,
): JsonSchema {
  const properties: Record<string, JsonValue> = {}
  for (const [name, s] of Object.entries(columns)) {
    const d = declared?.[name]
    if (d !== undefined) {
      properties[name] = { ...DECLARED[d.type] }
      continue
    }
    const sum = summarize(s)
    const base = JSON_TYPE[sum.type]
    properties[name] = {
      type: s.nulls > 0 && sum.type !== 'null' ? [base.type, 'null'] : base.type,
      ...(base.format === undefined ? {} : { format: base.format }),
      'x-portara': {
        dominant: sum.dominant,
        confidence: sum.confidence,
        count: s.count,
        nulls: s.nulls,
        ambiguous: sum.ambiguous,
        ...(sum.patterns.length > 0 ? { patterns: sum.patterns } : {}),
      },
    }
  }
  for (const [name, d] of Object.entries(declared ?? {})) {
    if (!(name in properties)) properties[name] = { ...DECLARED[d.type] }
  }
  return { type: 'object', properties }
}
