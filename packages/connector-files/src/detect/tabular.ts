import type {
  DetectionFinding as Finding,
  DetectionQuestion as Question,
  JsonObject,
  JsonValue,
} from '@portara-io/core'

import type { FieldSpec } from '../config.js'
import type { Row } from '../formats/tabular.js'

import { type ColumnSummary, emptySummary, observe, summarize } from '../infer/summary.js'

export type { Finding, Question }

const isText = (c: JsonValue | undefined): c is string => typeof c === 'string' && c.trim() !== ''
const isFilled = (c: JsonValue | undefined): boolean =>
  c !== undefined && c !== null && !(typeof c === 'string' && c.trim() === '')

export interface HeaderLocation {
  row: number
  /** 1 when exactly one row qualified; lower when the choice was between candidates or a fallback. */
  confidence: number
}

/**
 * The header is the widest row whose cells are all non-empty text and whose
 * next row is filled to (at least) the same width less one. A title block's
 * rows qualify too, but they are narrow — the real header of an export is its
 * widest all-text row. Falls back to the first row at low confidence.
 */
export function locateHeader(rows: Row[]): HeaderLocation {
  const candidates: { row: number; width: number }[] = []
  for (let i = 0; i < rows.length - 1; i++) {
    const r = rows[i] as Row
    const next = rows[i + 1] as Row
    if (
      r.cells.length >= 1 &&
      r.cells.every(isText) &&
      next.cells.length >= r.cells.length - 1 &&
      next.cells.some(isFilled)
    ) {
      candidates.push({ row: r.row, width: r.cells.length })
    }
  }
  if (candidates.length === 0) return { row: rows[0]?.row ?? 1, confidence: 0.3 }
  const widest = candidates.reduce((a, b) => (b.width > a.width ? b : a))
  return { row: widest.row, confidence: candidates.length === 1 ? 1 : 0.7 }
}

const DECIMAL_COMMA = /^-?\d{1,3}(\.\d{3})*,\d+$|^-?\d+,\d+$/

export interface Proposal {
  fields: Record<string, FieldSpec>
  keyFields?: string[]
  findings: Finding[]
  questions: Question[]
}

/**
 * Field specs for columns with one unambiguous type; questions for the rest;
 * a unique identifier-like column (integer or text, never a measure or a
 * date) as the key candidate. Nothing here carries a sample value.
 */
export function proposeFields(records: JsonObject[], fromXlsx: boolean): Proposal {
  const columns = new Map<string, ColumnSummary>()
  const distinct = new Map<string, Set<string>>()
  const commaLike = new Map<string, number>()
  const digitsOnly = new Map<string, number>()
  for (const rec of records) {
    for (const [name, value] of Object.entries(rec)) {
      let s = columns.get(name)
      if (!s) columns.set(name, (s = emptySummary()))
      observe(s, value)
      if (value !== null) {
        let set = distinct.get(name)
        if (!set) distinct.set(name, (set = new Set()))
        set.add(JSON.stringify(value))
      }
      if (typeof value === 'string' && DECIMAL_COMMA.test(value.trim())) {
        commaLike.set(name, (commaLike.get(name) ?? 0) + 1)
      }
      if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
        digitsOnly.set(name, (digitsOnly.get(name) ?? 0) + 1)
      }
    }
  }
  const fields: Record<string, FieldSpec> = {}
  const findings: Finding[] = []
  const questions: Question[] = []
  // Key candidates with a rank: integers and digit-only identifiers (`007`)
  // outrank free text, so an id column wins over a unique description column.
  const keyable: { name: string; rank: number }[] = []
  for (const [name, s] of columns) {
    const sum = summarize(s)
    const nonNull = s.count - s.nulls
    const unique = s.nulls === 0 && s.count > 1 && distinct.get(name)?.size === s.count
    if (nonNull === 0 || sum.confidence < 1 || sum.type === 'string') {
      if (nonNull > 0 && commaLike.get(name) === nonNull) {
        questions.push({
          property: `/fields/${name}`,
          message: 'values such as "1,5" may be decimals with a comma separator',
          options: [{ type: 'decimal', decimalSeparator: ',' }],
        })
      } else if (unique && sum.type === 'string') {
        keyable.push({ name, rank: digitsOnly.get(name) === nonNull ? 2 : 1 })
      }
      continue
    }
    if (sum.type === 'date') {
      if (fromXlsx || sum.patterns.length === 0) fields[name] = { type: 'date' }
      else if (sum.patterns.length === 1) {
        fields[name] = { type: 'date', pattern: sum.patterns[0] as string }
      } else {
        questions.push({
          property: `/fields/${name}/pattern`,
          message: 'every date fits more than one pattern',
          options: sum.patterns,
        })
      }
      continue
    }
    if (sum.type === 'datetime') fields[name] = { type: 'datetime' }
    else if (sum.type === 'integer') {
      fields[name] = { type: 'integer' }
      if (unique) keyable.push({ name, rank: 2 })
    } else if (sum.type === 'decimal') fields[name] = { type: 'decimal' }
    else if (sum.type === 'boolean') fields[name] = { type: 'boolean' }
  }
  for (const [name, spec] of Object.entries(fields)) {
    findings.push({ property: `/fields/${name}/type`, value: spec.type, confidence: 1 })
  }
  const out: Proposal = { fields, findings, questions }
  const topRank = Math.max(0, ...keyable.map((k) => k.rank))
  const best = keyable.filter((k) => k.rank === topRank).map((k) => k.name)
  if (best.length === 1) {
    out.keyFields = best
    findings.push({ property: '/key/fields', value: out.keyFields, confidence: 0.7 })
  } else if (best.length > 1) {
    questions.push({
      property: '/key/fields',
      message: 'several columns are unique across the sample; choose the stable one',
      options: best,
    })
  } else {
    questions.push({
      property: '/key/fields',
      message:
        'no column is unique across the sample; declare key.fields or omit key for a content hash',
    })
  }
  return out
}
