import type { EngineContext, RowEnvelope, RowFailure, TransformResult } from '@portara-io/core'

import { canonicalJson } from '@portara-io/core'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { CompileOptions, CompiledStep } from '../types.js'

import { TransformContractError } from '../types.js'

type ApplyFn = (rows: RowEnvelope[], ctx: EngineContext) => unknown

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

export async function buildScriptStep(
  id: string,
  params: string,
  opts: CompileOptions,
): Promise<CompiledStep> {
  let mod: Record<string, unknown>
  try {
    mod = (await import(pathToFileURL(resolve(opts.baseDir, params)).href)) as Record<
      string,
      unknown
    >
  } catch {
    throw new Error(`script "${params}" cannot be loaded`)
  }
  const apply = mod['apply']
  if (typeof apply !== 'function') {
    throw new Error(`script "${params}" must export an async function \`apply(rows, ctx)\``)
  }

  return {
    id,
    kind: 'script',
    async apply(rows, ctx): Promise<TransformResult> {
      // Unclaimed input rows by (key, ordinal); a script's output must claim distinct ones.
      const pending = new Map<string, RowEnvelope[]>()
      const idOf = (m: { idempotencyKey: string; ordinal: number }): string =>
        `${m.idempotencyKey}\u0000${m.ordinal}`
      for (const r of rows) {
        const k = idOf(r.meta)
        const list = pending.get(k)
        if (list) list.push(r)
        else pending.set(k, [r])
      }

      const result: unknown = await (apply as ApplyFn)(rows, ctx)
      if (!isRecord(result) || !Array.isArray(result['ok']) || !Array.isArray(result['failed'])) {
        throw new TransformContractError(id, 'apply must return { ok: [], failed: [] }')
      }

      const claim = (candidate: unknown, where: string): RowEnvelope => {
        const meta = isRecord(candidate) ? candidate['meta'] : undefined
        if (
          !isRecord(meta) ||
          typeof meta['idempotencyKey'] !== 'string' ||
          typeof meta['ordinal'] !== 'number'
        ) {
          throw new TransformContractError(id, `${where} row has no usable meta`)
        }
        const key = meta['idempotencyKey']
        const ordinal = meta['ordinal']
        const original = pending.get(idOf({ idempotencyKey: key, ordinal }))?.shift()
        if (!original) {
          throw new TransformContractError(
            id,
            `${where} row (key ${key}, ordinal ${ordinal}) is not an unclaimed input row`,
          )
        }
        if (canonicalJson(meta) !== canonicalJson(original.meta)) {
          throw new TransformContractError(
            id,
            `${where} row (key ${key}, ordinal ${ordinal}) changed its meta`,
          )
        }
        return candidate as RowEnvelope
      }

      const ok = (result['ok'] as unknown[]).map((r) => claim(r, 'ok'))
      const failed = (result['failed'] as unknown[]).map((f): RowFailure => {
        const failure = isRecord(f) ? f : {}
        const row = claim(failure['row'], 'failed')
        return {
          row,
          stepId: id,
          errorClass: failure['errorClass'] === 'retryable' ? 'retryable' : 'terminal',
          message: String(failure['message']),
        }
      })
      return { ok, failed }
    },
  }
}
