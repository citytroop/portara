import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { cacheKey, LlmCache, PROMPT_TEMPLATE_VERSION } from '../src/index.js'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })))
})
async function freshDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'llm-cache-'))
  roots.push(root)
  return join(root, 'llm-cache')
}

describe('cacheKey', () => {
  it('depends on model, promptVersion, system text and sent fields, and on nothing else', () => {
    const base = { model: 'm', promptVersion: 1, system: 'S', sent: { b: 1, a: 'x' } }
    expect(cacheKey(base)).toBe(cacheKey({ ...base, sent: { a: 'x', b: 1 } }))
    expect(cacheKey(base)).not.toBe(cacheKey({ ...base, promptVersion: 2 }))
    expect(cacheKey(base)).not.toBe(cacheKey({ ...base, system: 'S2' }))
    expect(cacheKey(base)).not.toBe(cacheKey({ ...base, model: 'm2' }))
    expect(cacheKey(base)).not.toBe(cacheKey({ ...base, sent: { a: 'y', b: 1 } }))
    expect(cacheKey(base)).toMatch(/^[0-9a-f]{64}$/)
  })
  it('exposes a template version of 2 (neutral wording, configurable flags)', () => {
    expect(PROMPT_TEMPLATE_VERSION).toBe(2)
  })
})

describe('LlmCache', () => {
  it('put then get round-trips, a miss is undefined, and the file sits at <dir>/<key>.json', async () => {
    const dir = await freshDir()
    const c = new LlmCache(dir)
    expect(await c.get('k')).toBeUndefined()
    const entry = {
      key: 'k',
      provider: 'anthropic',
      model: 'm',
      promptVersion: 1,
      sent: { d: 'x' },
      answer: {
        categoryGroup: 'G',
        category: 'C',
        categoryDetail: null,
        confidence: 0.9,
        note: 'n',
        flags: [],
      },
    }
    await c.put(entry)
    expect(await c.get('k')).toEqual(entry)
    expect((await readdir(dir)).sort()).toEqual(['k.json'])
    expect(JSON.parse(await readFile(join(dir, 'k.json'), 'utf8'))).toEqual(entry)
  })
  it('a second put for the same key replaces the entry and leaves no temporary file', async () => {
    const dir = await freshDir()
    const c = new LlmCache(dir)
    const base = {
      key: 'k',
      provider: 'anthropic',
      model: 'm',
      promptVersion: 1,
      sent: {},
      answer: {
        categoryGroup: 'G',
        category: 'C',
        categoryDetail: null,
        confidence: 1,
        note: '',
        flags: [],
      },
    }
    await c.put(base)
    await c.put({ ...base, answer: { ...base.answer, category: 'D' } })
    expect((await c.get('k'))?.answer.category).toBe('D')
    expect(await readdir(dir)).toEqual(['k.json'])
  })
})
