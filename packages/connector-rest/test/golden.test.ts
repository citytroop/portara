import { collectNdjson, writeSourceToNdjson } from '@portara-io/core'
import { expectGolden, makeEngineContext } from '@portara-io/testkit'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { RestConfig } from '../src/config.js'
import type { FetchLike } from '../src/http/request.js'

import { createRestEngine, restEngineProfile } from '../src/engine.js'
import { noSleep } from './fake-fetch.js'

const pages: unknown[][] = [
  [
    { id: 1, name: 'Ada', updated_at: '2026-01-01T09:00:00Z' },
    { id: 2, name: 'Grace', updated_at: '2026-01-02T09:00:00Z' },
  ],
  [{ id: 3, name: 'Alan', updated_at: '2026-01-03T09:00:00Z' }],
]

const fetch: FetchLike = async (url) => {
  const page = Number(new URL(url).searchParams.get('page') ?? '1')
  return new Response(JSON.stringify({ data: pages[page - 1] ?? [] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

const config: RestConfig = {
  baseUrl: 'https://api.test/',
  pagination: { strategy: 'page', size: 2 },
  cache: { mode: 'off' },
  incremental: { cursorField: 'updated_at' },
  streams: [
    {
      name: 'customers',
      request: { path: '/customers', query: { updated_since: '{{ window.from }}' } },
      records: '$.data[*]',
      keyFields: ['id'],
      window: { start: '2026-01-01', format: 'date-time' },
      retainRaw: true,
    },
  ],
}

describe('rest golden', () => {
  it('pins the row shape and the idempotency keys of a paged extraction', async () => {
    const ctx = makeEngineContext({
      runId: '01JBRESTGOLDEN00000000000',
      sourceId: 'rest-golden',
      now: () => new Date('2026-09-24T10:00:00Z'),
    })
    const engine = await createRestEngine(restEngineProfile(), {
      fetch,
      sleep: noSleep,
      readFile: async () => '',
      random: () => 0.5,
    }).create(config, ctx)

    const [stream] = await engine.discover()
    const path = join(ctx.workDir, 'customers.ndjson')
    const end = await writeSourceToNdjson(engine, stream!, ctx, path)
    const back = await collectNdjson(path)

    expect(end.rows).toBe(3)
    expect(end.cursor).toEqual({ kind: 'timestamp', value: '2026-01-03T09:00:00Z' })
    await expectGolden(
      back.rows.map((r) => ({ payload: r.payload, raw: r.meta.raw, key: r.meta.idempotencyKey })),
      'test/golden/rest-page.json',
    )
  })
})
