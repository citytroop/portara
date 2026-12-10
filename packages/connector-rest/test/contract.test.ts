import { sourceEngineContract } from '@portara-io/testkit'
import { describe, expect, it } from 'vitest'

import type { RestConfig } from '../src/config.js'
import type { FetchLike } from '../src/http/request.js'

import { createRestEngine, restEngineProfile } from '../src/engine.js'
import { noSleep } from './fake-fetch.js'

const PAGE_SIZE = 2

/**
 * The customers the fixture API holds. It honours the `since` parameter the
 * stream renders from `{{ window.from }}`, exactly as a real incremental API
 * would — without that, a resume would return every row again and the
 * contract suite's subset/superset assertion would have nothing to catch.
 */
const customers = [
  { id: 1, updated_at: '2026-01-01' },
  { id: 2, updated_at: '2026-01-02' },
  { id: 3, updated_at: '2026-01-03' },
]

/** Fixture pages; the last (short/empty) page ends pagination. */
const eventPages: unknown[][] = [
  // duplicate rows, no key fields: proves content-hash occurrence keys
  [{ t: 'a' }, { t: 'a' }, { t: 'b' }],
  [],
]

const pagedFetch: FetchLike = async (url) => {
  const u = new URL(url)
  const page = Number(u.searchParams.get('page') ?? '1')
  const body = u.pathname.endsWith('/customers')
    ? customers
        .filter((c) => c.updated_at >= (u.searchParams.get('since') ?? ''))
        .slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
    : (eventPages[page - 1] ?? [])
  return new Response(JSON.stringify({ data: body }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

const config: RestConfig = {
  baseUrl: 'https://api.test/',
  pagination: { strategy: 'page', size: PAGE_SIZE },
  cache: { mode: 'off' },
  // No overlap: a resume reads strictly from the cursor, so the resumed set is
  // a real subset of the full read rather than the whole thing again.
  incremental: { overlapDays: 0 },
  streams: [
    {
      name: 'customers',
      request: { path: '/customers', query: { since: '{{ window.from }}' } },
      records: '$.data[*]',
      keyFields: ['id'],
      cursorField: 'updated_at',
      window: { start: '2025-01-01' },
    },
    { name: 'events', request: { path: '/events' }, records: '$.data[*]' },
  ],
}

sourceEngineContract({ describe, it, expect }, () => ({
  module: createRestEngine(restEngineProfile(), {
    fetch: pagedFetch,
    sleep: noSleep,
    readFile: async () => '',
    random: () => 0.5,
  }),
  config,
  expectedStreams: ['customers', 'events'],
}))
