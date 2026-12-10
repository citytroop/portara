import type { JsonObject, JsonValue, RowMeta } from '@portara-io/core'

import { Jexl } from 'jexl'

import { setOwn } from './own.js'

export class ExpressionCompileError extends Error {
  constructor(
    public readonly source: string,
    detail: string,
  ) {
    super(detail)
    this.name = 'ExpressionCompileError'
  }
}

export interface CompiledExpression {
  source: string
  /** JSON-safe result; undefined when the expression yields nothing usable (caller decides null/drop). */
  evaluate(payload: JsonObject, meta: RowMeta): JsonValue | undefined
}

const FORBIDDEN = /\b(__proto__|constructor|prototype)\b/

const nullish = (v: unknown): v is null | undefined => v === null || v === undefined

function num(v: unknown): number | undefined {
  if (nullish(v)) return undefined
  const n = Number(v)
  return Number.isFinite(n) ? n : undefined
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined
}

const helpers: Record<string, (...args: unknown[]) => unknown> = {
  lower: (v) => str(v)?.toLowerCase(),
  upper: (v) => str(v)?.toUpperCase(),
  trim: (v) => str(v)?.trim(),
  length: (v) => (typeof v === 'string' || Array.isArray(v) ? v.length : undefined),
  number: num,
  abs: (v) => {
    const n = num(v)
    return n === undefined ? undefined : Math.abs(n)
  },
  contains: (v, needle) => {
    if (nullish(v)) return undefined
    if (typeof v === 'string') return v.includes(String(needle))
    if (Array.isArray(v)) return v.includes(needle)
    return undefined
  },
  startsWith: (v, p) => str(v)?.startsWith(String(p)),
  endsWith: (v, p) => str(v)?.endsWith(String(p)),
  matches: (v, pattern, flags) => {
    const f = flags === undefined ? '' : flags
    if (f !== '' && f !== 'i')
      throw new Error(`matches: flags must be '' or 'i', got '${String(f)}'`)
    if (nullish(v)) return undefined
    return new RegExp(String(pattern), f).test(String(v))
  },
}

const jexl = new Jexl()
for (const [name, fn] of Object.entries(helpers)) {
  jexl.addTransform(name, fn)
  jexl.addFunction(name, fn)
}

function isPlainObject(v: object): boolean {
  const proto: unknown = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

/** Admit only JSON values; one bad inner value voids the whole result. */
function toJsonValue(v: unknown): JsonValue | undefined {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined
  if (Array.isArray(v)) {
    const out: JsonValue[] = []
    for (const item of v as unknown[]) {
      const j = toJsonValue(item)
      if (j === undefined) return undefined
      out.push(j)
    }
    return out
  }
  if (typeof v === 'object' && isPlainObject(v)) {
    const out: JsonObject = {}
    for (const [k, item] of Object.entries(v)) {
      const j = toJsonValue(item)
      if (j === undefined) return undefined
      setOwn(out, k, j)
    }
    return out
  }
  return undefined
}

export function compileExpression(source: string): CompiledExpression {
  if (FORBIDDEN.test(source)) {
    throw new ExpressionCompileError(source, 'expression uses a forbidden identifier')
  }
  let compiled: ReturnType<Jexl['compile']>
  try {
    compiled = jexl.compile(source)
  } catch (err) {
    throw new ExpressionCompileError(source, err instanceof Error ? err.message : String(err))
  }
  return {
    source,
    evaluate(payload, meta) {
      const context = Object.assign(Object.create(null) as Record<string, unknown>, payload, {
        payload,
        meta,
      })
      return toJsonValue(compiled.evalSync(context))
    },
  }
}
