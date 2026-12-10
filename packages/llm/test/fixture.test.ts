import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  AuthRequiredError,
  FixtureProvider,
  LlmConfigError,
  ProviderRefusalError,
  ProviderUnavailableError,
  ScriptedProvider,
  type ClassifyRequest,
  type SentRecord,
  type Usage,
} from '../src/index.js'

const ZERO: Usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
const A_GROCERIES = {
  categoryGroup: 'Food',
  category: 'Groceries',
  categoryDetail: null,
  confidence: 0.9,
  note: 'supermarket',
  flags: [],
}

function req(items: SentRecord[]): ClassifyRequest {
  return { model: 'm', system: 's', user: 'u', schema: { type: 'object' }, items }
}

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })))
})
async function tmpFile(content: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'llm-fixture-'))
  roots.push(root)
  const f = join(root, 'fixture.json')
  await writeFile(f, content)
  return f
}

describe('FixtureProvider', () => {
  it('answers by subset match, leaves unmatched indexes out and counts calls', async () => {
    const p = new FixtureProvider([{ match: { description: 'TESCO' }, answer: A_GROCERIES }])
    const res = await p.classify(
      req([{ description: 'TESCO', amount: '-1' }, { description: 'UBER' }]),
    )
    expect(res.answers).toEqual([{ index: 0, ...A_GROCERIES }])
    expect(res.truncated).toBe(false)
    expect(res.usage).toEqual(ZERO)
    expect(p.calls).toBe(1)
    expect(p.requests).toHaveLength(1)
  })

  it('takes the first matching entry per item', async () => {
    const p = new FixtureProvider([
      { match: { description: 'TESCO' }, answer: A_GROCERIES },
      { match: { description: 'TESCO' }, answer: { ...A_GROCERIES, category: 'Other' } },
    ])
    const res = await p.classify(req([{ description: 'TESCO' }]))
    expect(res.answers[0]?.category).toBe('Groceries')
  })

  it('loads a fixture file', async () => {
    const f = await tmpFile(
      JSON.stringify({ answers: [{ match: { description: 'TESCO' }, answer: A_GROCERIES }] }),
    )
    const p = await FixtureProvider.fromFile(f)
    const res = await p.classify(req([{ description: 'TESCO' }]))
    expect(res.answers).toEqual([{ index: 0, ...A_GROCERIES }])
  })

  it('fromFile rejects a malformed file with ConfigError', async () => {
    const f = await tmpFile('{"answers": "no"}')
    await expect(FixtureProvider.fromFile(f)).rejects.toMatchObject({ name: 'ConfigError' })
  })

  it('fromFile rejects an unreadable file and invalid JSON with ConfigError', async () => {
    await expect(FixtureProvider.fromFile('/nonexistent/fixture.json')).rejects.toBeInstanceOf(
      LlmConfigError,
    )
    const f = await tmpFile('not json')
    await expect(FixtureProvider.fromFile(f)).rejects.toBeInstanceOf(LlmConfigError)
  })

  it('fromFile rejects an entry without match and answer objects, naming the file and index', async () => {
    const f = await tmpFile(
      JSON.stringify({ answers: [{ match: { description: 'X' }, answer: 'no' }] }),
    )
    await expect(FixtureProvider.fromFile(f)).rejects.toThrow(/fixture\.json.*answers\[0\]/)
    await expect(FixtureProvider.fromFile(f)).rejects.toMatchObject({ name: 'ConfigError' })
  })

  it('replays a bad answer as recorded (the step, not the provider, rejects it)', async () => {
    const f = await tmpFile(
      JSON.stringify({
        answers: [{ match: { description: 'X' }, answer: { ...A_GROCERIES, confidence: 1.7 } }],
      }),
    )
    const p = await FixtureProvider.fromFile(f)
    const res = await p.classify(req([{ description: 'X' }]))
    expect(res.answers).toEqual([{ index: 0, ...A_GROCERIES, confidence: 1.7 }])
  })
})

describe('ScriptedProvider', () => {
  it('returns then throws in order', async () => {
    const p = new ScriptedProvider([
      { answers: [], usage: ZERO, truncated: false },
      new ProviderUnavailableError('429', 429),
    ])
    await p.classify(req([]))
    await expect(p.classify(req([]))).rejects.toBeInstanceOf(ProviderUnavailableError)
    await expect(p.classify(req([]))).rejects.toThrow('scripted provider exhausted')
    expect(p.calls).toBe(3)
    expect(p.requests).toHaveLength(3)
  })
})

describe('error classes', () => {
  it('have the names the CLI classifies', () => {
    const auth = new AuthRequiredError('m', 'i')
    expect(auth.name).toBe('AuthRequiredError')
    expect(auth.instructions).toBe('i')
    expect(new LlmConfigError('m').name).toBe('ConfigError')
    const unavailable = new ProviderUnavailableError('down', 503)
    expect(unavailable.name).toBe('ProviderUnavailableError')
    expect(unavailable.status).toBe(503)
    const refusal = new ProviderRefusalError('cyber')
    expect(refusal.name).toBe('ProviderRefusalError')
    expect(refusal.message).toBe('model refused the batch (category: cyber)')
    expect(new ProviderRefusalError(null).message).toBe(
      'model refused the batch (category: unknown)',
    )
  })
})
