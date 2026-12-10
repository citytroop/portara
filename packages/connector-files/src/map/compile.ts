import type { JsonObject, JsonValue } from '@portara-io/core'

import type { ParseFailure } from '../errors.js'
import type { RawRecord } from '../plan.js'
import type { FieldMap, Scalar } from './spec.js'

import { ConfigError } from '../errors.js'
import { negateDecimal } from '../fields/decimal.js'

export interface FieldMapOptions {
  /** Records leave out fields that have no value (XML): a missing column is null, not a failure. */
  sparse: boolean
}

export type MapRow = (typed: JsonObject, raw: RawRecord) => JsonObject | ParseFailure

/** A row-level failure inside an expression; turned into a ParseFailure by the compiled map. */
class MapFailure extends Error {}

type Eval = (rec: JsonObject) => JsonValue

const OPS = ['from', 'const', 'negate', 'concat', 'lookup', 'capture', 'first'] as const
type Op = (typeof OPS)[number]

const ALLOWED: Record<Op, string[]> = {
  from: ['optional'],
  const: [],
  negate: ['when', 'negative', 'positive'],
  concat: ['separator'],
  lookup: ['table', 'default'],
  capture: ['pattern', 'group'],
  first: [],
}

const DECIMAL = /^-?\d+(\.\d+)?$/
/** Output name segments that would reach an object's prototype instead of an own field. */
const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype'])
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const isScalar = (v: unknown): v is Scalar =>
  typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'

function column(path: string[], optional: boolean, sparse: boolean): Eval {
  const label = path.join('.')
  return (rec) => {
    let v: JsonValue = rec
    for (const part of path) {
      if (!isObject(v) || !Object.hasOwn(v, part)) {
        if (optional || sparse) return null
        throw new MapFailure(`mapped column "${label}" is not in the record`)
      }
      v = v[part] as JsonValue
    }
    if (typeof v !== 'string') return v
    const t = v.trim()
    return t === '' ? null : t
  }
}

function negated(v: JsonValue): JsonValue {
  if (typeof v === 'number') return v === 0 ? 0 : -v
  if (typeof v === 'string' && DECIMAL.test(v)) return negateDecimal(v)
  throw new MapFailure('negate needs a number or a decimal')
}

function text(v: JsonValue, op: string): string {
  if (!isScalar(v)) throw new MapFailure(`${op} needs text, a number or a boolean`)
  return String(v)
}

function compile(expr: unknown, where: string, opts: FieldMapOptions): Eval {
  if (typeof expr === 'string') {
    if (expr === '') throw new ConfigError(`${where}: a column name cannot be empty`)
    return column([expr], false, opts.sparse)
  }
  if (!isObject(expr)) {
    throw new ConfigError(`${where}: expected a column name or an object with one operation`)
  }
  const ops = OPS.filter((o) => o in expr)
  if (ops.length !== 1) {
    throw new ConfigError(
      `${where}: expected exactly one of ${OPS.join(', ')}, got ${ops.length === 0 ? 'none' : ops.join(' and ')}`,
    )
  }
  const op = ops[0] as Op
  for (const k of Object.keys(expr)) {
    if (k !== op && k !== 'required' && !ALLOWED[op].includes(k)) {
      throw new ConfigError(`${where}: "${k}" is not an option of ${op}`)
    }
  }
  const sub = (e: unknown, name: string): Eval => compile(e, `${where}.${name}`, opts)
  const list = (v: unknown, name: string): Eval[] => {
    if (!Array.isArray(v) || v.length === 0) {
      throw new ConfigError(`${where}.${name}: expected a non-empty list`)
    }
    return v.map((e, i) => sub(e, `${name}[${i}]`))
  }
  const scalars = (v: unknown, name: string): Set<string> => {
    if (!Array.isArray(v) || v.length === 0 || !v.every(isScalar)) {
      throw new ConfigError(`${where}.${name}: expected a non-empty list of values`)
    }
    return new Set(v.map(String))
  }
  const run = ((): Eval => {
    switch (op) {
      case 'from': {
        const p = expr['from']
        const path = typeof p === 'string' ? [p] : p
        if (
          !Array.isArray(path) ||
          path.length === 0 ||
          !path.every((s) => typeof s === 'string' && s !== '')
        ) {
          throw new ConfigError(`${where}.from: expected a column name or a list of names`)
        }
        return column(path as string[], expr['optional'] === true, opts.sparse)
      }
      case 'const': {
        const c = expr['const']
        if (!isScalar(c)) {
          throw new ConfigError(`${where}.const: expected text, a number or a boolean`)
        }
        return () => c
      }
      case 'negate': {
        const value = sub(expr['negate'], 'negate')
        if (expr['when'] === undefined) {
          if (expr['negative'] !== undefined || expr['positive'] !== undefined) {
            throw new ConfigError(`${where}: negative and positive need when`)
          }
          return (rec) => {
            const v = value(rec)
            return v === null ? null : negated(v)
          }
        }
        const when = sub(expr['when'], 'when')
        const negative = scalars(expr['negative'], 'negative')
        const positive = scalars(expr['positive'], 'positive')
        for (const n of negative) {
          if (positive.has(n)) {
            throw new ConfigError(`${where}: "${n}" is both negative and positive`)
          }
        }
        return (rec) => {
          const v = value(rec)
          if (v === null) return null
          const ind = when(rec)
          const key = ind === null ? undefined : text(ind, 'negate.when')
          if (key !== undefined && negative.has(key)) return negated(v)
          if (key !== undefined && positive.has(key)) {
            // Validates the operand even when the sign stays: a non-number is a bad row either way.
            negated(v)
            return v
          }
          throw new MapFailure('the sign indicator is neither negative nor positive')
        }
      }
      case 'concat': {
        const parts = list(expr['concat'], 'concat')
        const sep = expr['separator'] ?? ''
        if (typeof sep !== 'string') throw new ConfigError(`${where}.separator: expected text`)
        return (rec) => {
          const out: string[] = []
          for (const p of parts) {
            const v = p(rec)
            if (v !== null) out.push(text(v, 'concat'))
          }
          return out.length === 0 ? null : out.join(sep)
        }
      }
      case 'lookup': {
        const value = sub(expr['lookup'], 'lookup')
        const table = expr['table']
        if (!isObject(table) || !Object.values(table).every(isScalar)) {
          throw new ConfigError(`${where}.table: expected an object of fixed values`)
        }
        const dflt = expr['default']
        if (dflt !== undefined && !isScalar(dflt)) {
          throw new ConfigError(`${where}.default: expected text, a number or a boolean`)
        }
        const entries = new Map(Object.entries(table as Record<string, Scalar>))
        return (rec) => {
          const v = value(rec)
          if (v === null) return dflt ?? null
          const hit = entries.get(text(v, 'lookup'))
          if (hit !== undefined) return hit
          if (dflt !== undefined) return dflt
          throw new MapFailure('lookup has no entry for this value and no default')
        }
      }
      case 'capture': {
        const value = sub(expr['capture'], 'capture')
        const pattern = expr['pattern']
        if (typeof pattern !== 'string') {
          throw new ConfigError(`${where}.pattern: expected a regular expression`)
        }
        let re: RegExp
        let groups: number
        try {
          re = new RegExp(pattern, 'u')
          // `pattern|` always matches the empty string, so the match array's length is the group count + 1.
          groups = (new RegExp(`${pattern}|`, 'u').exec('') as RegExpExecArray).length - 1
        } catch (err) {
          throw new ConfigError(`${where}.pattern: ${(err as Error).message}`)
        }
        const group = expr['group'] ?? 1
        if (typeof group !== 'number' || !Number.isInteger(group) || group < 0 || group > groups) {
          throw new ConfigError(`${where}.group: the pattern has ${groups} group(s)`)
        }
        return (rec) => {
          const v = value(rec)
          if (v === null) return null
          if (typeof v !== 'string') throw new MapFailure('capture needs text')
          const hit = re.exec(v)?.[group]?.trim()
          return hit === undefined || hit === '' ? null : hit
        }
      }
      case 'first': {
        const parts = list(expr['first'], 'first')
        return (rec) => {
          for (const p of parts) {
            const v = p(rec)
            if (v !== null) return v
          }
          return null
        }
      }
    }
  })()
  if (expr['required'] !== true) return run
  return (rec) => {
    const v = run(rec)
    if (v === null) throw new MapFailure('required value is null')
    return v
  }
}

/**
 * Compiles a `fieldMap` block into the `mapRow` hook of a stream plan. Every
 * mistake in the block is a `ConfigError` here, before any file is read; at
 * run time an expression either yields a value or rejects the row.
 */
export function compileFieldMap(map: FieldMap, opts: FieldMapOptions): MapRow {
  if (!isObject(map) || Object.keys(map).length === 0) {
    throw new ConfigError('fieldMap: expected at least one output field')
  }
  const entries = Object.entries(map).map(([name, expr]) => {
    const path = name.split('.')
    if (path.some((p) => p === '')) throw new ConfigError(`fieldMap.${name}: empty name segment`)
    const bad = path.find((p) => FORBIDDEN_SEGMENTS.has(p))
    if (bad !== undefined) {
      throw new ConfigError(`fieldMap.${name}: "${bad}" cannot be an output name segment`)
    }
    return { name, path, run: compile(expr, `fieldMap.${name}`, opts) }
  })
  for (const a of entries) {
    for (const b of entries) {
      if (a !== b && b.name.startsWith(`${a.name}.`)) {
        throw new ConfigError(`fieldMap: "${a.name}" and "${b.name}" cannot both be mapped`)
      }
    }
  }
  return (typed, raw) => {
    const out: JsonObject = {}
    for (const e of entries) {
      let v: JsonValue
      try {
        v = e.run(typed)
      } catch (err) {
        if (!(err instanceof MapFailure)) throw err
        return { file: raw.file.name, row: raw.row, column: e.name, reason: err.message }
      }
      let target = out
      for (const part of e.path.slice(0, -1)) {
        if (!Object.hasOwn(target, part)) target[part] = {}
        target = target[part] as JsonObject
      }
      target[e.path[e.path.length - 1] as string] = v
    }
    return out
  }
}
