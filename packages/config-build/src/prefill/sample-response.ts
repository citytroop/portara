import type { JsonObject, JsonValue } from '@portara-io/core'

import type { Prefill } from './detection.js'

import { emptyPrefill } from './detection.js'

const isObject = (v: JsonValue | undefined): v is JsonObject =>
  v !== undefined && v !== null && typeof v === 'object' && !Array.isArray(v)
const isRecordArray = (v: JsonValue): v is JsonObject[] =>
  Array.isArray(v) && v.length > 0 && v.every(isObject)

const DATE = /^\d{4}-\d{2}-\d{2}$/
const DATE_TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/

/** Every JSONPath to an array of objects, in document order: `$[*]`, `$.data[*]`, `$.a.b[*]`. */
function recordPaths(doc: JsonValue): { path: string; records: JsonObject[] }[] {
  const out: { path: string; records: JsonObject[] }[] = []
  const walk = (v: JsonValue, path: string): void => {
    if (isRecordArray(v)) {
      out.push({ path: `${path}[*]`, records: v })
      return
    }
    if (isObject(v)) for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`)
  }
  walk(doc, '$')
  return out
}

/** Top-level names, then nested names one level down, dotted. Names only. */
function columnsOf(records: JsonObject[]): string[] {
  const top = [...new Set(records.flatMap((r) => Object.keys(r)))]
  const nested = top.flatMap((k) => {
    const subs = records.map((r) => r[k]).filter(isObject)
    return [...new Set(subs.flatMap((s) => Object.keys(s)))].map((s) => `${k}.${s}`)
  })
  const out: string[] = []
  for (const k of top) {
    out.push(k)
    out.push(...nested.filter((n) => n.startsWith(`${k}.`)))
  }
  return out
}

/**
 * Deterministic pre-fill for `type: rest` from one saved response:
 * the record array, a unique scalar field as the key, date fields as cursor
 * candidates. Nothing else is read; no value is kept.
 */
export function prefillFromSampleResponse(doc: JsonValue): Prefill {
  const p = emptyPrefill()
  const arrays = recordPaths(doc)
  if (arrays.length === 0) {
    p.notes.push('sample response: no array of objects found; `records` was not pre-filled')
    return p
  }
  if (arrays.length > 1) {
    p.questions.push({
      property: '/streams/0/records',
      message: 'several arrays of objects in the response; which one holds the records?',
      options: arrays.map((a) => a.path),
    })
    p.notes.push(
      'sample response: several arrays of objects; key, cursor and columns are offered once the records path is chosen',
    )
    return p
  }
  const only = arrays[0] as { path: string; records: JsonObject[] }
  p.config['streams'] = [{ records: only.path }]
  p.findings.push({ property: '/streams/0/records', value: only.path, confidence: 1 })
  const chosen = only.records
  p.columns = columnsOf(chosen)
  const scalarIn = (k: string): boolean =>
    chosen.every((r) => r[k] !== undefined && r[k] !== null && typeof r[k] !== 'object')
  const unique = Object.keys(chosen[0] as JsonObject).filter(
    (k) => scalarIn(k) && new Set(chosen.map((r) => JSON.stringify(r[k]))).size === chosen.length,
  )
  const pick = unique.length === 1 ? unique[0] : undefined
  if (pick !== undefined) {
    const stream = (p.config['streams'] as JsonObject[])[0] as JsonObject
    stream['keyFields'] = [pick]
    p.findings.push({
      property: '/streams/0/keyFields',
      value: [pick],
      confidence: 0.7,
    })
  } else if (unique.length > 0) {
    p.questions.push({
      property: '/streams/0/keyFields',
      message:
        'fields that are distinct across the sampled records; choose the stable key (null for none)',
      options: unique,
      required: false,
    })
  }
  const dates = Object.keys(chosen[0] as JsonObject).filter((k) =>
    chosen.every(
      (r) =>
        typeof r[k] === 'string' && (DATE.test(r[k] as string) || DATE_TIME.test(r[k] as string)),
    ),
  )
  if (dates.length > 0) {
    p.questions.push({
      property: '/incremental/cursorField',
      message:
        'fields whose values are all dates or date-times; pick the one that advances (null for a full read every run)',
      options: dates,
      required: false,
    })
  }
  return p
}
