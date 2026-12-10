import type { JsonObject, SourceBatch } from '@portara-io/core'

import { makeEngineContext } from '@portara-io/testkit'
import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

import type { RestConfig } from '../src/config.js'
import type { RestProfile } from '../src/engine.js'
import type { ReadPlan } from '../src/plan.js'

import { createRestEngine, restEngineProfile } from '../src/engine.js'
import { AuthRequiredError } from '../src/errors.js'
import { manifest } from '../src/manifest.js'
import { fakeFetch, noSleep } from './fake-fetch.js'

const page = (n: number): JsonObject => ({
  data:
    n === 1
      ? [
          { id: 1, updated_at: '2026-01-01' },
          { id: 2, updated_at: '2026-01-03' },
        ]
      : n === 2
        ? [{ id: 3, updated_at: '2026-01-02' }]
        : [],
})

type Fetch = ReturnType<typeof fakeFetch>['fetch']

function engineWith(fetch: Fetch, profile: RestProfile<RestConfig> = restEngineProfile()) {
  return createRestEngine(profile, {
    fetch,
    sleep: noSleep,
    readFile: async () => '',
    random: () => 0.5,
  })
}

const config: RestConfig = {
  baseUrl: 'https://api.test/',
  pagination: { strategy: 'page', size: 2 },
  rateLimit: { maxCallsPerDay: 10 },
  cache: { mode: 'read-through', ttl: '1h' },
  incremental: { cursorField: 'updated_at', overlapDays: 1 },
  streams: [
    {
      name: 'items',
      request: { path: '/items', query: { since: '{{ window.from }}' } },
      records: '$.data[*]',
      keyFields: ['id'],
      window: { start: '2025-12-01' },
    },
  ],
}

/** A profile that serves a hand-built plan, the way a domain profile does. */
const fixedProfile = (plan: ReadPlan): RestProfile<RestConfig> => ({
  manifest,
  plan: async () => plan,
  http: () => ({ cache: { mode: 'off' } }),
})

async function drain(batches: AsyncIterable<SourceBatch>): Promise<SourceBatch[]> {
  const out: SourceBatch[] = []
  for await (const b of batches) out.push(b)
  return out
}

describe('RestReader through restEngine', () => {
  it('pages, keys, ordinals and a monotone timestamp cursor per batch', async () => {
    const { fetch, calls } = fakeFetch([
      { match: (u) => u.includes('/items'), reply: (n) => ({ body: page(n) }) },
    ])
    const ctx = makeEngineContext({ now: () => new Date('2026-09-24T10:00:00Z') })
    const engine = await engineWith(fetch).create(config, ctx)
    const [stream] = await engine.discover()
    const batches = await drain(engine.read(stream!))

    expect(batches.map((b) => b.rows.length)).toEqual([2, 1])
    expect(batches.map((b) => b.cursor)).toEqual([
      { kind: 'timestamp', value: '2026-01-03' },
      { kind: 'timestamp', value: '2026-01-03' },
    ])
    expect(batches.flatMap((b) => b.rows.map((r) => r.meta.ordinal))).toEqual([0, 1, 2])
    expect(batches.map((b) => b.seq)).toEqual([0, 1])
    expect(new Set(batches.flatMap((b) => b.rows.map((r) => r.meta.idempotencyKey))).size).toBe(3)
    expect(calls[0]?.url).toContain('since=2025-12-01')
    expect(calls.length).toBe(2) // the short second page ends pagination; no third request
  })

  it('incremental.start seeds window.from when the stream has no window.start', async () => {
    const { window: _window, ...stream } = config.streams[0]!
    const seeded: RestConfig = {
      ...config,
      incremental: { cursorField: 'updated_at', start: '2026-01-10' },
      streams: [stream],
    }
    const first = fakeFetch([{ match: () => true, reply: (n) => ({ body: page(n) }) }])
    const a = await engineWith(first.fetch).create(seeded, makeEngineContext())
    await drain(a.read((await a.discover())[0]!))
    expect(first.calls[0]?.url).toContain('since=2026-01-10')

    // The stream's own window.start wins over the pipeline-wide one.
    const second = fakeFetch([{ match: () => true, reply: (n) => ({ body: page(n) }) }])
    const b = await engineWith(second.fetch).create(
      { ...seeded, streams: [{ ...stream, window: { start: '2025-12-01' } }] },
      makeEngineContext(),
    )
    await drain(b.read((await b.discover())[0]!))
    expect(second.calls[0]?.url).toContain('since=2025-12-01')
  })

  it('resume re-reads from cursor − overlap', async () => {
    const { fetch, calls } = fakeFetch([{ match: () => true, reply: (n) => ({ body: page(n) }) }])
    const engine = await engineWith(fetch).create(config, makeEngineContext())
    const [stream] = await engine.discover()
    await drain(engine.read(stream!, { kind: 'timestamp', value: '2026-01-03' }))
    expect(calls[0]?.url).toContain('since=2026-01-02')
  })

  it('cache hits do not touch the limiter and count in stats; the second read is served from disk', async () => {
    const { fetch, calls } = fakeFetch([{ match: () => true, reply: (n) => ({ body: page(n) }) }])
    const ctx = makeEngineContext()
    const mod = engineWith(fetch)
    const read = async () => {
      const engine = await mod.create(config, ctx)
      const [stream] = await engine.discover()
      await drain(engine.read(stream!))
      return engine.stats()
    }
    const first = await read()
    const second = await read()

    expect(calls.length).toBe(2)
    expect(first.cache).toEqual({ hits: 0, misses: 2, writes: 2 })
    expect(second.cache).toEqual({ hits: 2, misses: 0, writes: 0 })
    expect(first.rateLimit.usage).toEqual({ items: 2 })
    // the cached run never acquires; usage() still reports the persisted budget
    expect(second.rateLimit.usage).toEqual({ items: 2 })
    const ledger = JSON.parse(
      await readFile(`${ctx.workDir}/cache/${ctx.sourceId}/budget.json`, 'utf8'),
    ) as { buckets: Record<string, number> }
    expect(ledger.buckets).toEqual({ items: 2 })
  })

  it('fails closed on a records path that resolves to nothing', async () => {
    const { fetch } = fakeFetch([{ match: () => true, reply: () => ({ body: { nope: 1 } }) }])
    const engine = await engineWith(fetch).create(config, makeEngineContext())
    const [stream] = await engine.discover()
    await expect(drain(engine.read(stream!))).rejects.toThrow(/records path/)
  })

  it('stops with an error when pagination loops (same request twice)', async () => {
    const { fetch } = fakeFetch([
      { match: () => true, reply: () => ({ body: { data: [{ id: 1 }], next: 'same' } }) },
    ])
    const cfg: RestConfig = {
      ...config,
      incremental: {},
      pagination: { strategy: 'cursor', tokenPath: '$.next', param: 'after' },
    }
    const engine = await engineWith(fetch).create(cfg, makeEngineContext())
    const [stream] = await engine.discover()
    await expect(drain(engine.read(stream!))).rejects.toThrow(/pagination loop/)
  })

  it('rejects a key strategy the generic engine does not implement', async () => {
    const { fetch } = fakeFetch([{ match: () => true, reply: (n) => ({ body: page(n) }) }])
    const cfg: RestConfig = { ...config, key: { strategy: 'banking-tiered' } }
    const engine = await engineWith(fetch).create(cfg, makeEngineContext())
    await expect(engine.discover()).rejects.toThrow(/banking-tiered/)
  })

  it('reports an unrenderable request path as an extraction error', async () => {
    const { fetch } = fakeFetch([{ match: () => true, reply: (n) => ({ body: page(n) }) }])
    const cfg: RestConfig = {
      ...config,
      streams: [{ ...config.streams[0]!, request: { path: '/items/{{ partition.id }}' } }],
    }
    const engine = await engineWith(fetch).create(cfg, makeEngineContext())
    const [stream] = await engine.discover()
    await expect(drain(engine.read(stream!))).rejects.toThrow(/missing variable/)
  })

  it('emits inline rows as one batch with a "none" cursor and no HTTP call', async () => {
    const { fetch, calls } = fakeFetch([{ match: () => true, reply: () => ({ body: {} }) }])
    const plan: ReadPlan = {
      baseUrl: 'https://api.test/',
      streams: [
        {
          descriptor: { name: 'accounts', supportsIncremental: false, keyFields: ['id'] },
          requests: [{ request: { path: '/accounts' }, bucket: 'accounts', vars: {} }],
          records: '$',
          pagination: undefined,
          key: { kind: 'natural', fields: ['id'] },
          inline: [{ id: 'a' }, { id: 'b' }],
          retainRaw: false,
        },
      ],
    }
    const engine = await engineWith(fetch, fixedProfile(plan)).create(config, makeEngineContext())
    const [stream] = await engine.discover()
    const batches = await drain(engine.read(stream!))

    expect(batches.length).toBe(1)
    expect(batches[0]?.cursor).toEqual({ kind: 'none', value: null })
    expect(batches[0]?.rows.map((r) => r.payload)).toEqual([{ id: 'a' }, { id: 'b' }])
    expect(batches[0]?.rows.map((r) => r.meta.ordinal)).toEqual([0, 1])
    expect(calls.length).toBe(0)
  })

  it('applies mapRow and afterPage before keys, while the paginator still sees the raw page', async () => {
    const raws = [
      { id: 1, created_at: '2026-02-02T00:00:00Z' },
      { id: 2, created_at: '2026-02-01T00:00:00Z' },
    ]
    const { fetch, calls } = fakeFetch([
      {
        match: () => true,
        reply: (n) =>
          n === 1 ? { body: raws } : { body: [{ id: 3, created_at: '2026-01-31T00:00:00Z' }] },
      },
    ])
    const plan: ReadPlan = {
      baseUrl: 'https://api.test/',
      streams: [
        {
          descriptor: { name: 'legs', supportsIncremental: false },
          requests: [{ request: { path: '/tx' }, bucket: 'legs', vars: {} }],
          records: '$',
          pagination: {
            strategy: 'last-record',
            fieldPath: '$.created_at',
            param: 'to',
            sizeParam: 'count',
            size: 2,
          },
          key: { kind: 'content-hash' },
          mapRow: (raw) => ({ ...raw, mapped: true }),
          // one raw record explodes into two payload rows
          afterPage: (rows) =>
            rows.flatMap(({ payload, raw }) => [
              { payload: { ...payload, leg: 'a' }, raw },
              { payload: { ...payload, leg: 'b' }, raw },
            ]),
          retainRaw: true,
        },
      ],
    }
    const engine = await engineWith(fetch, fixedProfile(plan)).create(config, makeEngineContext())
    const [stream] = await engine.discover()
    const batches = await drain(engine.read(stream!))

    expect(batches.map((b) => b.rows.length)).toEqual([4, 2])
    expect(batches[0]?.rows.map((r) => r.payload)).toEqual([
      { id: 1, created_at: '2026-02-02T00:00:00Z', mapped: true, leg: 'a' },
      { id: 1, created_at: '2026-02-02T00:00:00Z', mapped: true, leg: 'b' },
      { id: 2, created_at: '2026-02-01T00:00:00Z', mapped: true, leg: 'a' },
      { id: 2, created_at: '2026-02-01T00:00:00Z', mapped: true, leg: 'b' },
    ])
    // both exploded rows keep the raw record they came from
    expect(batches[0]?.rows.map((r) => r.meta.raw)).toEqual([raws[0], raws[0], raws[1], raws[1]])
    expect(new Set(batches[0]?.rows.map((r) => r.meta.idempotencyKey)).size).toBe(4)
    // the second request carries the last *raw* record's created_at
    expect(calls[1]?.url).toContain('to=2026-02-01T00:00:00Z')
  })

  it('hands afterPage the request the page came from, so one request per partition can filter', async () => {
    const { fetch } = fakeFetch([
      { match: () => true, reply: () => ({ body: [{ id: 1 }, { id: 2 }] }) },
    ])
    const plan: ReadPlan = {
      baseUrl: 'https://api.test/',
      streams: [
        {
          descriptor: { name: 'legs', supportsIncremental: false },
          requests: [
            { request: { path: '/tx' }, bucket: 'acc-1', vars: { partition: { id: 'acc-1' } } },
            { request: { path: '/tx2' }, bucket: 'acc-2', vars: { partition: { id: 'acc-2' } } },
          ],
          records: '$',
          pagination: { strategy: 'none' },
          key: { kind: 'content-hash' },
          // Only the first record of each partition's page survives.
          afterPage: (rows, req) =>
            rows
              .slice(0, 1)
              .map(({ payload, raw }) => ({ payload: { ...payload, bucket: req.bucket }, raw })),
          retainRaw: false,
        },
      ],
    }
    const engine = await engineWith(fetch, fixedProfile(plan)).create(config, makeEngineContext())
    const [stream] = await engine.discover()
    const batches = await drain(engine.read(stream!))

    expect(batches.flatMap((b) => b.rows.map((r) => r.payload))).toEqual([
      { id: 1, bucket: 'acc-1' },
      { id: 1, bucket: 'acc-2' },
    ])
  })

  it('defaults an incremental stream to a one-day overlap when none is configured', async () => {
    const { fetch, calls } = fakeFetch([{ match: () => true, reply: (n) => ({ body: page(n) }) }])
    const cfg: RestConfig = { ...config, incremental: { cursorField: 'updated_at' } }
    const engine = await engineWith(fetch).create(cfg, makeEngineContext())
    const [stream] = await engine.discover()
    await drain(engine.read(stream!, { kind: 'timestamp', value: '2026-01-03' }))
    expect(calls[0]?.url).toContain('since=2026-01-02')
  })

  it('fails closed on a row without a value for the cursor field', async () => {
    const { fetch } = fakeFetch([
      { match: () => true, reply: () => ({ body: { data: [{ id: 1 }] } }) },
    ])
    const engine = await engineWith(fetch).create(config, makeEngineContext())
    const [stream] = await engine.discover()
    await expect(drain(engine.read(stream!))).rejects.toThrow(/has no value for cursor field/)
  })

  it('takes the cursor value from cursorOf when the plan gives one, still failing closed on none', async () => {
    const { fetch } = fakeFetch([
      {
        match: () => true,
        reply: () => ({
          body: {
            data: [{ id: 1, booked: '2026-01-01' }, { id: 2, seen: '2026-01-05' }, { id: 3 }],
          },
        }),
      },
    ])
    const stream = (rows: number): ReadPlan => ({
      baseUrl: 'https://api.test/',
      streams: [
        {
          descriptor: { name: 'tx', supportsIncremental: true, cursorField: 'booked' },
          requests: [{ request: { path: '/tx' }, bucket: 'tx', vars: {} }],
          records: '$.data[*]',
          pagination: undefined,
          key: { kind: 'natural', fields: ['id'] },
          cursorField: 'booked',
          cursorOf: (p) => p['booked'] ?? p['seen'],
          afterPage: (pairs) => pairs.slice(0, rows),
          retainRaw: false,
        },
      ],
    })
    const ok = await engineWith(fetch, fixedProfile(stream(2))).create(config, makeEngineContext())
    const [s] = await ok.discover()
    const batches = await drain(ok.read(s!))
    expect(batches[0]?.cursor).toEqual({ kind: 'timestamp', value: '2026-01-05' })

    const bad = await engineWith(fetch, fixedProfile(stream(3))).create(config, makeEngineContext())
    const [t] = await bad.discover()
    await expect(drain(bad.read(t!))).rejects.toThrow(/has no value for cursor field/)
  })

  it('yields an empty last batch carrying the cursor when a page comes back empty', async () => {
    const { fetch } = fakeFetch([
      { match: () => true, reply: (n) => ({ body: n === 1 ? page(1) : { data: [] } }) },
    ])
    const engine = await engineWith(fetch).create(config, makeEngineContext())
    const [stream] = await engine.discover()
    const batches = await drain(engine.read(stream!))
    expect(batches.map((b) => b.rows.length)).toEqual([2, 0])
    expect(batches[1]?.cursor).toEqual({ kind: 'timestamp', value: '2026-01-03' })
  })

  it('re-plans after a failed plan instead of replaying the error', async () => {
    const { fetch } = fakeFetch([{ match: () => true, reply: (n) => ({ body: page(n) }) }])
    let attempts = 0
    const flaky: RestProfile<RestConfig> = {
      manifest,
      plan: async () => {
        if (attempts++ === 0) throw new AuthRequiredError('no session', 'run portara auth')
        return { baseUrl: 'https://api.test/', streams: [] }
      },
      http: () => ({ cache: { mode: 'off' } }),
    }
    const engine = await engineWith(fetch, flaky).create(config, makeEngineContext())
    await expect(engine.discover()).rejects.toThrow(/no session/)
    expect(await engine.discover()).toEqual([])
    expect(attempts).toBe(2)
  })
})
