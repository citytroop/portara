import type { StreamDescriptor } from '@portara-io/core'

import { collectNdjson, writeSourceToNdjson } from '@portara-io/core'
import { expectGolden, makeEngineContext } from '@portara-io/testkit'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { bookshelfFetch, config, engineWith, now, TOKEN } from './helpers.js'

describe('bookshelf golden', () => {
  it('pins the rows and the keys of a full extraction', async () => {
    const ctx = makeEngineContext({ sourceId: 'bookshelf', now })
    const engine = engineWith(bookshelfFetch().fetch).create(config, ctx)
    const [books] = await engine.discover()

    // The same path `portara extract --out` takes: write NDJSON, read it back.
    const path = join(ctx.workDir, 'books.ndjson')
    await writeSourceToNdjson(engine, books as StreamDescriptor, ctx, path)
    const back = await collectNdjson(path)

    expect(back.complete).toBe(true)
    expect(back.rows.length).toBe(5)
    // The golden file holds what must never change by accident: each row's
    // payload and its idempotency key. Refresh it on purpose with UPDATE_GOLDEN=1.
    await expectGolden(
      back.rows.map((r) => ({ payload: r.payload, key: r.meta.idempotencyKey })),
      'test/golden/books.json',
    )

    // The staging file can be shared: the token never reaches it.
    expect(readFileSync(path, 'utf8')).not.toContain(TOKEN)
  })
})
