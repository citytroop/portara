import type { RowEnvelope, RowFailure, TransformResult } from '@portara-io/core'

import type { CompiledStep } from '../types.js'

import { compileExpression } from '../expression.js'
import { terminalFailure } from './failure.js'

export function buildFilterStep(id: string, params: string): CompiledStep {
  const compiled = compileExpression(params)

  function filterRow(row: RowEnvelope): RowEnvelope | RowFailure | 'drop' {
    try {
      const result = compiled.evaluate(row.payload, row.meta)
      // Keep row when result is truthy; falsy or undefined → drop
      if (result) {
        return row
      }
      return 'drop'
    } catch {
      return terminalFailure(row, id, 'expression failed')
    }
  }

  return {
    id,
    kind: 'filter',
    apply(rows): Promise<TransformResult> {
      const ok: RowEnvelope[] = []
      const failed: RowFailure[] = []
      for (const r of rows) {
        const res = filterRow(r)
        if (res === 'drop') {
          // Dropped rows: absent from ok and failed
        } else if ('stepId' in res) {
          failed.push(res)
        } else {
          ok.push(res)
        }
      }
      return Promise.resolve({ ok, failed })
    },
  }
}
