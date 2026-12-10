import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { CacheLike } from '../src/http/client.js'

import { ResponseCache } from '../src/cache/response-cache.js'
import { requestKey, type HttpRequest, type HttpResponse } from '../src/http/request.js'
import { parseDuration } from '../src/util/duration.js'

const req: HttpRequest = {
  method: 'GET',
  url: 'https://x/a',
  query: { q: '1' },
  headers: { authorization: 'Bearer SECRET' },
}
const res: HttpResponse = {
  status: 200,
  headers: { 'x-h': '1' },
  body: { a: 1 },
  fetchedAt: '2026-09-24T10:00:00Z',
  fromCache: false,
}
const dir = () => mkdtempSync(join(tmpdir(), 'portara-cache-'))
let t = Date.parse('2026-09-24T10:00:00Z')
const now = () => new Date(t)

// Structural proof that ResponseCache satisfies what HttpClient expects.
const _c: CacheLike = new ResponseCache(dir(), { mode: 'off', ttlMs: 0, now })
void _c

describe('ResponseCache', () => {
  it('parses durations', () => {
    expect(parseDuration('12h')).toBe(43_200_000)
    expect(parseDuration('500ms')).toBe(500)
  })
  it('read-through: miss then hit within ttl, marks fromCache', async () => {
    const c = new ResponseCache(dir(), { mode: 'read-through', ttlMs: parseDuration('1h'), now })
    expect(await c.get(requestKey(req), req)).toBeUndefined()
    await c.put(requestKey(req), req, res)
    const hit = await c.get(requestKey(req), req)
    expect(hit?.body).toEqual({ a: 1 })
    expect(hit?.fromCache).toBe(true)
    expect(c.stats()).toEqual({ hits: 1, misses: 1, writes: 1 })
  })
  it('read-through: expired entry is a miss; replay ignores ttl', async () => {
    const d = dir()
    const c = new ResponseCache(d, { mode: 'read-through', ttlMs: 1000, now })
    await c.put(requestKey(req), req, res)
    t += 5000
    expect(await c.get(requestKey(req), req)).toBeUndefined()
    const replay = new ResponseCache(d, { mode: 'replay', ttlMs: 1000, now })
    expect((await replay.get(requestKey(req), req))?.fromCache).toBe(true)
  })
  it('replay: a miss throws ReplayMissError', async () => {
    const c = new ResponseCache(dir(), { mode: 'replay', ttlMs: 0, now })
    await expect(c.get('nope', req)).rejects.toMatchObject({ name: 'ReplayMissError' })
  })
  it('record: never reads, always writes; off: neither', async () => {
    const d = dir()
    const rec = new ResponseCache(d, { mode: 'record', ttlMs: 1e9, now })
    await rec.put(requestKey(req), req, res)
    expect(await rec.get(requestKey(req), req)).toBeUndefined()
    const off = new ResponseCache(d, { mode: 'off', ttlMs: 1e9, now })
    await off.put('k2', req, res)
    expect(readdirSync(d)).toEqual([`${requestKey(req)}.json`])
  })
  it('cache entry contains no Authorization header and no non-2xx bodies', async () => {
    const d = dir()
    const c = new ResponseCache(d, { mode: 'read-through', ttlMs: 1e9, now })
    await c.put(requestKey(req), req, res)
    await c.put('err', req, { ...res, status: 500 })
    const text = readFileSync(join(d, `${requestKey(req)}.json`), 'utf8')
    expect(text).not.toContain('SECRET')
    expect(text).not.toMatch(/authorization/i)
    expect(readdirSync(d)).toHaveLength(1)
  })
})
