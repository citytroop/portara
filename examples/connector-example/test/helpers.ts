import type { FetchLike, RestEngineModule } from '@portara-io/connector-rest'

import { createRestEngine } from '@portara-io/connector-rest'
import { readFileSync } from 'node:fs'

import type { BookshelfConfig } from '../src/config.js'

import { bookshelfProfile } from '../src/profile.js'

const FIXTURES = new URL('fixtures/', import.meta.url)

/** A recorded response body from `test/fixtures/`. */
export const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(name, FIXTURES), 'utf8'))

export const TOKEN = 'test-token-not-a-secret'

/** Three books per request, so the five recorded books span two pages. */
export const config: BookshelfConfig = { token: TOKEN, pageSize: 3 }

/** A fixed clock: `extractedAt` and the request window never depend on the day the test runs. */
export const now = (): Date => new Date('2026-05-01T10:00:00Z')

/**
 * The `updated_since` of a resume from the cursor of page 1
 * (`2026-03-05T12:00:00Z`), minus the default overlap of one hour.
 */
export const RESUME_FROM = '2026-03-05T11:00:00.000Z'

export interface Call {
  url: URL
  headers: Record<string, string>
}

/**
 * A `fetch` that answers from the recorded fixtures and never touches the
 * network. It keeps every call, so a test can check what the engine asked for.
 * A request with no fixture gets a 404, which fails the read.
 */
export function bookshelfFetch(): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = []
  const fetch: FetchLike = async (url, init) => {
    const u = new URL(url)
    calls.push({ url: u, headers: Object.fromEntries(new Headers(init.headers)) })
    const page = u.searchParams.get('page')
    const since = u.searchParams.get('updated_since')
    let body: unknown
    if (u.pathname === '/v1/books') {
      if (since === null && page === '1') body = fixture('books-page-1.json')
      if (since === null && page === '2') body = fixture('books-page-2.json')
      if (since === RESUME_FROM && page === '1') body = fixture('books-since.json')
    }
    return body === undefined
      ? Response.json({ error: `no fixture for ${u.pathname}${u.search}` }, { status: 404 })
      : Response.json(body)
  }
  return { fetch, calls }
}

/** The engine module wired to a fake `fetch`, with waits between retries switched off. */
export function engineWith(fetch: FetchLike): RestEngineModule<BookshelfConfig> {
  return createRestEngine(bookshelfProfile, { fetch, sleep: async () => undefined })
}
