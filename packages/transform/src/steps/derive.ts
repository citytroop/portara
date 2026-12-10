import type { JsonObject, RowEnvelope, RowFailure, TransformResult } from '@portara-io/core'

import type { CompiledStep } from '../types.js'

import { compileExpression } from '../expression.js'
import { setOwn } from '../own.js'
import { terminalFailure } from './failure.js'

export function buildDeriveStep(id: string, params: JsonObject): CompiledStep {
  // Pre-compile all expressions
  const expressions = Object.entries(params).reduce(
    (acc, [field, expr]) => {
      setOwn(acc, field, compileExpression(expr as string))
      return acc
    },
    {} as Record<string, ReturnType<typeof compileExpression>>,
  )

  function deriveRow(row: RowEnvelope): RowEnvelope | RowFailure {
    // Each field is evaluated against the input snapshot
    const snapshot = row.payload
    const computed: JsonObject = {}

    for (const [field, expr] of Object.entries(expressions)) {
      try {
        const value = expr.evaluate(snapshot, row.meta)
        // undefined result → null; otherwise use the value
        setOwn(computed, field, value ?? null)
      } catch {
        return terminalFailure(row, id, `expression failed: ${field}`)
      }
    }

    // Replace payload with original fields plus derived ones
    const payload: JsonObject = { ...row.payload }
    for (const [k, v] of Object.entries(computed)) setOwn(payload, k, v)
    return { ...row, payload }
  }

  return {
    id,
    kind: 'derive',
    apply(rows): Promise<TransformResult> {
      const ok: RowEnvelope[] = []
      const failed: RowFailure[] = []
      for (const r of rows) {
        const res = deriveRow(r)
        if ('stepId' in res) {
          failed.push(res)
        } else {
          ok.push(res)
        }
      }
      return Promise.resolve({ ok, failed })
    },
  }
}
