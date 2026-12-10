import type {
  CompiledPattern,
  DecimalOptions,
  JsonObject,
  JsonValue,
  RowEnvelope,
  RowFailure,
  TransformResult,
} from '@portara-io/core'

import {
  compilePattern,
  DECIMAL_LOCALES,
  decimalFromNumber,
  parseDate,
  parseDateTime,
  parseDecimalText,
  parseImpliedDecimal,
} from '@portara-io/core'

import type { CompiledExpression } from '../expression.js'
import type { CompiledStep } from '../types.js'

import { compileExpression } from '../expression.js'
import { setOwn } from '../own.js'
import { terminalFailure } from './failure.js'

type CastKind = 'string' | 'integer' | 'number' | 'boolean' | 'decimal' | 'date' | 'datetime'

/** Returns the cast value, or undefined when the value cannot be cast. */
type Caster = (v: JsonValue) => JsonValue | undefined

interface Op {
  target: string
  from: string
  expression?: CompiledExpression
  default?: JsonValue
  hasDefault: boolean
  cast?: { kind: CastKind; fn: Caster }
}

const SAFE = Number.MAX_SAFE_INTEGER
const TRUE_TOKENS = new Set(['true', 'yes', 'y', '1'])
const FALSE_TOKENS = new Set(['false', 'no', 'n', '0'])
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/

function str(p: JsonObject, key: string): string | undefined {
  const v = p[key]
  return typeof v === 'string' ? v : undefined
}

function num(p: JsonObject, key: string): number | undefined {
  const v = p[key]
  return typeof v === 'number' ? v : undefined
}

function decimalOptions(p: JsonObject): DecimalOptions {
  const locale = str(p, 'locale')
  const loc = locale === undefined ? undefined : DECIMAL_LOCALES[locale]
  const out: DecimalOptions = {
    decimalSeparator: str(p, 'decimalSeparator') ?? loc?.decimalSeparator ?? '.',
  }
  const group = str(p, 'groupSeparator') ?? loc?.groupSeparator
  if (group !== undefined) out.groupSeparator = group
  const scale = num(p, 'scale')
  if (scale !== undefined) out.scale = scale
  return out
}

function buildCaster(kind: CastKind, p: JsonObject): Caster {
  switch (kind) {
    case 'string':
      return (v) => (typeof v === 'object' ? undefined : String(v))
    case 'integer':
      return (v) => {
        if (typeof v === 'number') return Number.isInteger(v) && Math.abs(v) <= SAFE ? v : undefined
        if (typeof v === 'string' && /^[+-]?\d+$/.test(v.trim())) {
          const n = Number(v.trim())
          return Math.abs(n) <= SAFE ? n : undefined
        }
        return undefined
      }
    case 'number':
      return (v) => {
        if (typeof v === 'number') return Number.isFinite(v) ? v : undefined
        if (typeof v === 'string' && v.trim() !== '') {
          const n = Number(v)
          return Number.isFinite(n) ? n : undefined
        }
        return undefined
      }
    case 'boolean':
      return (v) => {
        if (typeof v === 'boolean') return v
        if (typeof v !== 'string') return undefined
        const t = v.trim().toLowerCase()
        if (TRUE_TOKENS.has(t)) return true
        if (FALSE_TOKENS.has(t)) return false
        return undefined
      }
    case 'decimal': {
      const opts = decimalOptions(p)
      const implied = num(p, 'impliedDecimals')
      return (v) => {
        if (typeof v === 'number') {
          return Number.isFinite(v) ? decimalFromNumber(v, opts.scale) : undefined
        }
        if (typeof v !== 'string') return undefined
        return implied === undefined
          ? parseDecimalText(v, opts)
          : parseImpliedDecimal(v, implied, opts.scale)
      }
    }
    case 'date': {
      const pattern = str(p, 'pattern')
      const compiled: CompiledPattern | undefined =
        pattern === undefined ? undefined : compilePattern(pattern)
      return (v) => {
        if (typeof v !== 'string') return undefined
        if (ISO_DATE.test(v)) return v
        return compiled === undefined ? undefined : parseDate(v, compiled)
      }
    }
    case 'datetime': {
      const pattern = str(p, 'pattern')
      const compiled = pattern === undefined ? undefined : compilePattern(pattern)
      const tz = str(p, 'timezone') ?? 'UTC'
      return (v) => {
        if (typeof v !== 'string') return undefined
        if (ISO_DATETIME.test(v)) return v
        return compiled === undefined ? undefined : parseDateTime(v, compiled, tz)
      }
    }
  }
}

function compileOps(params: JsonObject): Op[] {
  return Object.entries(params).map(([target, raw]) => {
    const rule = (raw ?? {}) as JsonObject
    const op: Op = {
      target,
      from: str(rule, 'from') ?? target,
      hasDefault: 'default' in rule,
    }
    if (rule['default'] !== undefined) op.default = rule['default']
    const expr = str(rule, 'expression')
    if (expr !== undefined) op.expression = compileExpression(expr)
    const cast = str(rule, 'cast') as CastKind | undefined
    if (cast !== undefined) op.cast = { kind: cast, fn: buildCaster(cast, rule) }
    return op
  })
}

export function buildMapStep(id: string, params: JsonObject): CompiledStep {
  const ops = compileOps(params)
  const targets = new Set(ops.map((o) => o.target))
  const renamedAway = new Set(
    ops.filter((o) => o.expression === undefined && o.from !== o.target).map((o) => o.from),
  )
  for (const t of targets) renamedAway.delete(t)

  function mapRow(row: RowEnvelope): RowEnvelope | RowFailure {
    const snapshot = row.payload
    const computed: JsonObject = {}
    for (const op of ops) {
      let value: JsonValue | undefined
      if (op.expression !== undefined) {
        try {
          value = op.expression.evaluate(snapshot, row.meta)
        } catch {
          return terminalFailure(row, id, `expression failed: ${op.target}`)
        }
      } else {
        value = Object.hasOwn(snapshot, op.from) ? snapshot[op.from] : undefined
      }
      let out: JsonValue = value ?? null
      if (out === null) {
        if (op.hasDefault) out = op.default ?? null
      } else if (op.cast !== undefined) {
        const cast = op.cast.fn(out)
        if (cast === undefined) {
          return terminalFailure(row, id, `cast failed: ${op.target} is not a ${op.cast.kind}`)
        }
        out = cast
      }
      setOwn(computed, op.target, out)
    }
    const payload: JsonObject = {}
    for (const [k, v] of Object.entries(snapshot)) if (!renamedAway.has(k)) setOwn(payload, k, v)
    for (const [k, v] of Object.entries(computed)) setOwn(payload, k, v)
    return { ...row, payload }
  }

  return {
    id,
    kind: 'map',
    apply(rows): Promise<TransformResult> {
      const ok: RowEnvelope[] = []
      const failed: RowFailure[] = []
      for (const r of rows) {
        const res = mapRow(r)
        if ('stepId' in res) failed.push(res)
        else ok.push(res)
      }
      return Promise.resolve({ ok, failed })
    },
  }
}
