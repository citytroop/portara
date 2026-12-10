import type { Cursor, SourceBatch } from '@portara-io/core'

import { makeEngineContext } from '@portara-io/testkit'
import { describe, expect, it } from 'vitest'

import type { BookshelfConfig } from '../src/config.js'

import { bookshelfFetch, config, engineWith, fixture, now, RESUME_FROM, TOKEN } from './helpers.js'

async function read(
  fetch: ReturnType<typeof bookshelfFetch>['fetch'],
  cursor?: Cursor,
  cfg: BookshelfConfig = config,
): Promise<SourceBatch[]> {
  const engine = engineWith(fetch).create(cfg, makeEngineContext({ sourceId: 'bookshelf', now }))
  const [books] = await engine.discover()
  if (books === undefined) throw new Error('no stream')
  const batches: SourceBatch[] = []
  for await (const batch of engine.read(books, cursor)) batches.push(batch)
  return batches
}

const ids = (batches: SourceBatch[]): unknown[] =>
  batches.flatMap((b) => b.rows.map((r) => r.payload['id']))

describe('bookshelf read', () => {
  it('walks two pages and stops at the total the API reports', async () => {
    const { fetch, calls } = bookshelfFetch()
    const batches = await read(fetch)

    expect(calls.map((c) => c.url.searchParams.get('page'))).toEqual(['1', '2'])
    expect(calls.every((c) => c.url.searchParams.get('per_page') === '3')).toBe(true)
    // No cursor and no configured start: the filter is left out, not sent empty.
    expect(calls.every((c) => !c.url.searchParams.has('updated_since'))).toBe(true)

    expect(batches.map((b) => b.rows.length)).toEqual([3, 2])
    expect(ids(batches)).toEqual(['bk_0001', 'bk_0002', 'bk_0003', 'bk_0004', 'bk_0005'])
  })

  it('puts a cursor on every batch: the largest updatedAt seen so far', async () => {
    const batches = await read(bookshelfFetch().fetch)
    expect(batches.map((b) => b.cursor)).toEqual([
      { kind: 'timestamp', value: '2026-03-05T12:00:00Z' },
      { kind: 'timestamp', value: '2026-04-18T08:15:00Z' },
    ])
  })

  it('resumes from a cursor: asks for changes since the cursor minus the overlap', async () => {
    const full = await read(bookshelfFetch().fetch)
    const { fetch, calls } = bookshelfFetch()
    const resumed = await read(fetch, full[0]?.cursor)

    expect(calls.length).toBe(1)
    expect(calls[0]?.url.searchParams.get('updated_since')).toBe(RESUME_FROM)
    // bk_0003 is read again (the overlap). Its key is the same as the first
    // time, so a merge in the destination absorbs the repeat.
    expect(ids(resumed)).toEqual(['bk_0003', 'bk_0004', 'bk_0005'])
    const firstKey = full[0]?.rows[2]?.meta.idempotencyKey
    expect(resumed[0]?.rows[0]?.meta.idempotencyKey).toBe(firstKey)
  })

  it('sends the token as a bearer header, never in the URL', async () => {
    const { fetch, calls } = bookshelfFetch()
    await read(fetch)
    for (const call of calls) {
      expect(call.headers['authorization']).toBe(`Bearer ${TOKEN}`)
      expect(call.url.href).not.toContain(TOKEN)
    }
  })

  it('maps the API record to the row shape and keeps the raw record on request', async () => {
    const batches = await read(bookshelfFetch().fetch, undefined, { ...config, retainRaw: true })
    const first = batches[0]?.rows[0]
    expect(first?.payload).toEqual({
      id: 'bk_0001',
      title: 'The Quiet Harbour',
      author: 'Mara Ellison',
      isbn: '978-0-00-000001-1',
      publishedYear: 2019,
      pages: 312,
      updatedAt: '2026-01-12T09:30:00Z',
    })
    const page1 = fixture('books-page-1.json') as { data: unknown[] }
    expect(first?.meta.raw).toEqual(page1.data[0])
  })

  it('fails closed on a record with no id', async () => {
    const fetch = async (): Promise<Response> =>
      Response.json({
        data: [{ title: 'No id', updated_at: '2026-01-01T00:00:00Z' }],
        meta: { total_pages: 1 },
      })
    await expect(read(fetch)).rejects.toThrow('a book has no string "id"')
  })

  it('fails closed on a request the API refuses', async () => {
    const fetch = async (): Promise<Response> =>
      Response.json({ error: 'invalid token' }, { status: 401 })
    await expect(read(fetch)).rejects.toThrow('HTTP 401')
  })
})
