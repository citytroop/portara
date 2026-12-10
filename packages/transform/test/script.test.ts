import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// packages/transform/test/script.test.ts
import { describe, expect, it } from 'vitest'

import { buildScriptStep } from '../src/steps/script.js'
import { TransformContractError } from '../src/types.js'
import { ctx, row } from './helpers.js'

const script = async (body: string): Promise<{ dir: string; file: string }> => {
  const dir = await mkdtemp(join(tmpdir(), 'script-'))
  await writeFile(join(dir, 's.mjs'), body)
  return { dir, file: 's.mjs' }
}

describe('script', () => {
  it('runs apply(rows, ctx) and keeps the contract', async () => {
    const { dir, file } = await script(`export async function apply(rows) {
      return { ok: rows.map((r) => ({ ...r, payload: { ...r.payload, tagged: true } })), failed: [] }
    }`)
    const step = await buildScriptStep('5:script', file, { baseDir: dir })
    const out = await step.apply([row({ a: 1 })], ctx)
    expect(out.ok[0]?.payload['tagged']).toBe(true)
  })
  it('dropping rows is allowed (dedupe); the runner will count them', async () => {
    const { dir, file } = await script(`export async function apply(rows) {
      const seen = new Set(); const ok = []
      for (const r of rows) { if (!seen.has(r.meta.idempotencyKey)) { seen.add(r.meta.idempotencyKey); ok.push(r) } }
      return { ok, failed: [] }
    }`)
    const step = await buildScriptStep('5:script', file, { baseDir: dir })
    const out = await step.apply([row({ a: 1 }, 'k'), row({ a: 1 }, 'k')], ctx)
    expect(out.ok).toHaveLength(1)
  })
  it('a script that re-keys fails the run, not the row', async () => {
    const { dir, file } = await script(`export async function apply(rows) {
      return { ok: rows.map((r) => ({ ...r, meta: { ...r.meta, idempotencyKey: 'HAHA' } })), failed: [] }
    }`)
    const step = await buildScriptStep('5:script', file, { baseDir: dir })
    await expect(step.apply([row({ a: 1 })], ctx)).rejects.toThrow(TransformContractError)
  })
  it('a module without apply is a compile error', async () => {
    const { dir, file } = await script('export const nope = 1')
    await expect(buildScriptStep('5:script', file, { baseDir: dir })).rejects.toThrow(/apply/)
  })
  it('a returned failure gets the step id and a sane errorClass', async () => {
    const { dir, file } = await script(`export async function apply(rows) {
      return { ok: [], failed: rows.map((r) => ({ row: r, stepId: 'me', errorClass: 'weird', message: 'nope' })) }
    }`)
    const step = await buildScriptStep('5:script', file, { baseDir: dir })
    const out = await step.apply([row({ a: 1 })], ctx)
    expect(out.failed[0]).toMatchObject({ stepId: '5:script', errorClass: 'terminal' })
  })
  it('a script that throws fails the run, not the rows', async () => {
    const { dir, file } = await script(`export async function apply() { throw new Error('boom') }`)
    const step = await buildScriptStep('5:script', file, { baseDir: dir })
    await expect(step.apply([row({ a: 1 })], ctx)).rejects.toThrow('boom')
  })
  it('returning the same input row twice is a contract breach', async () => {
    const { dir, file } = await script(`export async function apply(rows) {
      return { ok: [rows[0], rows[0]], failed: [] }
    }`)
    const step = await buildScriptStep('5:script', file, { baseDir: dir })
    await expect(step.apply([row({ a: 1 })], ctx)).rejects.toThrow(TransformContractError)
  })
})
