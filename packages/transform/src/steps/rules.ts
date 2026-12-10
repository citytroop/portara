import type {
  JsonPrimitive,
  JsonValue,
  RowEnvelope,
  RowFailure,
  TransformResult,
} from '@portara-io/core'

import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parse } from 'yaml'

import type { CompileOptions, CompiledStep } from '../types.js'

import { compileExpression } from '../expression.js'
import { terminalFailure } from './failure.js'

interface Rule {
  when: string
  set: Record<string, JsonPrimitive>
}

async function loadRulesFile(file: string, opts: CompileOptions): Promise<Rule[]> {
  let text: string
  try {
    text = await readFile(resolve(opts.baseDir, file), 'utf8')
  } catch {
    throw new Error(`rules file "${file}" cannot be read`)
  }

  let parsed: unknown
  try {
    parsed = parse(text)
  } catch (e) {
    throw new Error(
      `rules file "${file}" parse error: ${e instanceof Error ? e.message : String(e)}`,
      { cause: e },
    )
  }

  if (!Array.isArray(parsed)) {
    throw new Error(`rules file "${file}" must be an array, got ${typeof parsed}`)
  }

  const rulesArray = parsed as unknown[]
  for (let i = 0; i < rulesArray.length; i++) {
    const item = rulesArray[i]
    if (typeof item !== 'object' || item === null) {
      throw new Error(`rules file "${file}": rule ${i} is not an object`)
    }
    if (!('when' in item)) {
      throw new Error(`rules file "${file}": rule ${i} is missing 'when'`)
    }
    if (!('set' in item)) {
      throw new Error(`rules file "${file}": rule ${i} is missing 'set'`)
    }
    const setVal = (item as Record<string, unknown>)['set']
    if (typeof setVal !== 'object' || setVal === null || Array.isArray(setVal)) {
      throw new Error(`rules file "${file}": rule ${i} 'set' must be a non-empty object`)
    }
    const setKeys = Object.keys(setVal)
    if (setKeys.length === 0) {
      throw new Error(`rules file "${file}": rule ${i} 'set' must be a non-empty object`)
    }
  }

  return rulesArray as unknown as Rule[]
}

export async function buildRulesStep(
  id: string,
  params: JsonValue,
  opts: CompileOptions,
): Promise<CompiledStep> {
  let rules: Rule[]

  if (typeof params === 'string') {
    rules = await loadRulesFile(params, opts)
  } else if (Array.isArray(params)) {
    rules = params as unknown as Rule[]
  } else {
    throw new Error('rules params must be a string path or an array')
  }

  // Pre-compile each when expression
  const compiled = rules.map((rule, i) => {
    try {
      return { expr: compileExpression(rule.when), set: rule.set }
    } catch (e) {
      throw new Error(`rules[${i}] when: ${e instanceof Error ? e.message : String(e)}`, {
        cause: e,
      })
    }
  })

  function applyRules(row: RowEnvelope): RowEnvelope | RowFailure {
    for (let i = 0; i < compiled.length; i++) {
      const rule = compiled[i]
      if (!rule) continue
      try {
        const result = rule.expr.evaluate(row.payload, row.meta)
        if (result) {
          // First match: spread set over payload and return
          return {
            ...row,
            payload: { ...row.payload, ...rule.set },
          }
        }
      } catch {
        // When expression threw: terminal failure naming the rule index
        return terminalFailure(row, id, `rules[${i}] failed`)
      }
    }
    // No match: return row unchanged
    return row
  }

  return {
    id,
    kind: 'rules',
    apply(rows): Promise<TransformResult> {
      const ok: RowEnvelope[] = []
      const failed: RowFailure[] = []
      for (const r of rows) {
        const res = applyRules(r)
        if ('stepId' in res) failed.push(res)
        else ok.push(res)
      }
      return Promise.resolve({ ok, failed })
    },
  }
}
