import { collectNdjson, type Cursor, writeSourceToNdjson } from '@portara-io/core'
import { makeEngineContext } from '@portara-io/testkit'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { CsvConfig } from '../src/config.js'

import { createFileEngine, csvEngine, csvProfile } from '../src/engine.js'
import { defaultFileDeps } from '../src/files/resolve.js'

function dir(): string {
  return mkdtempSync(join(tmpdir(), 'portara-reader-'))
}
function engineIn(d: string) {
  return createFileEngine(csvProfile(), { ...defaultFileDeps(), cwd: () => d })
}
async function readAll(d: string, config: CsvConfig, cursor?: Cursor) {
  const ctx = makeEngineContext({ sourceId: 'src' })
  const engine = engineIn(d).create(config, ctx)
  const [stream] = await engine.discover()
  const batches = []
  for await (const b of engine.read(stream!, cursor)) batches.push(b)
  return { engine, ctx, batches, stream: stream! }
}
const names = (cursor: Cursor): string[] => (cursor.value as { name: string }[]).map((e) => e.name)

describe('FileReader', () => {
  it('names the stream after the source id, types declared fields, keys by content hash per file', async () => {
    const d = dir()
    writeFileSync(join(d, 'a.csv'), 'id,amt\n1,1.5\n1,1.5\n')
    const { batches, stream } = await readAll(d, {
      path: 'a.csv',
      fields: { amt: { type: 'decimal' } },
    })
    expect(stream.name).toBe('src')
    expect(stream.supportsIncremental).toBe(true)
    const rows = batches.flatMap((b) => b.rows)
    expect(rows.map((r) => r.payload)).toEqual([
      { id: '1', amt: '1.5' },
      { id: '1', amt: '1.5' },
    ])
    expect(new Set(rows.map((r) => r.meta.idempotencyKey)).size).toBe(2)
    expect(rows[0]?.meta.raw).toEqual({ id: '1', amt: '1.5' })
  })
  it('emits the watermark of completed files only; a mid-file batch does not list the file', async () => {
    const d = dir()
    writeFileSync(join(d, 'a.csv'), 'x\n1\n2\n3\n')
    writeFileSync(join(d, 'b.csv'), 'x\n4\n')
    const { batches } = await readAll(d, { path: '*.csv', batchSize: 2 })
    expect(batches.map((b) => b.rows.length)).toEqual([2, 1, 1])
    expect(names(batches[0]!.cursor)).toEqual([])
    expect(names(batches[1]!.cursor)).toEqual(['a.csv'])
    expect(names(batches[2]!.cursor)).toEqual(['a.csv', 'b.csv'])
  })
  it('resume skips consumed files and still yields one batch carrying the cursor', async () => {
    const d = dir()
    writeFileSync(join(d, 'a.csv'), 'x\n1\n')
    const first = await readAll(d, { path: '*.csv' })
    const cursor = first.batches[first.batches.length - 1]!.cursor
    const second = await readAll(d, { path: '*.csv' }, cursor)
    expect(second.batches.length).toBe(1)
    expect(second.batches[0]!.rows).toEqual([])
    expect(second.batches[0]!.cursor).toEqual(cursor)
    expect(second.engine.stats().files).toEqual({ matched: 1, read: 0, skipped: 1, withRejects: 0 })
  })
  it('a changed file is re-read whole and replaces its watermark entry', async () => {
    const d = dir()
    writeFileSync(join(d, 'a.csv'), 'x\n1\n')
    const first = await readAll(d, { path: '*.csv' })
    writeFileSync(join(d, 'a.csv'), 'x\n1\n2\n')
    const second = await readAll(d, { path: '*.csv' }, first.batches[0]!.cursor)
    expect(second.batches.flatMap((b) => b.rows).length).toBe(2)
  })
  it('onError: fail throws FileParseError with file, row and column', async () => {
    const d = dir()
    writeFileSync(join(d, 'a.csv'), 'n\n1\nx\n')
    await expect(
      readAll(d, { path: 'a.csv', fields: { n: { type: 'integer' } } }),
    ).rejects.toMatchObject({ name: 'FileParseError', file: 'a.csv', row: 3, column: 'n' })
  })
  it('onError: reject writes the rejects file, counts, and keeps the file out of the watermark', async () => {
    const d = dir()
    writeFileSync(join(d, 'a.csv'), 'n\n1\nx\n2\n')
    const { engine, ctx, batches } = await readAll(d, {
      path: 'a.csv',
      onError: 'reject',
      fields: { n: { type: 'integer' } },
    })
    expect(batches.flatMap((b) => b.rows).map((r) => r.payload)).toEqual([{ n: 1 }, { n: 2 }])
    expect(batches[batches.length - 1]!.cursor.value).toEqual([])
    const stats = engine.stats()
    expect(stats.rows).toEqual({ emitted: 2, empty: 0, rejected: 1 })
    expect(stats.files.withRejects).toBe(1)
    const path = join(ctx.workDir, 'rejects', ctx.runId, 'src.ndjson')
    const lines = readFileSync(path, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as unknown)
    expect(lines).toEqual([
      { file: 'a.csv', row: 3, column: 'n', reason: 'not an integer', raw: { n: 'x' } },
    ])
    expect(stats.rejectsPath).toBe(path)
  })
  it('stats count extraction only, not the discover() sample', async () => {
    const d = dir()
    writeFileSync(join(d, 'a.csv'), 'id\n1\n\n\n')
    const { engine } = await readAll(d, { path: 'a.csv' })
    expect(engine.stats().rows).toEqual({ emitted: 1, empty: 2, rejected: 0 })
  })
  it('more rejects than maxRejects is RejectLimitError', async () => {
    const d = dir()
    writeFileSync(join(d, 'a.csv'), 'n\nx\ny\n')
    await expect(
      readAll(d, {
        path: 'a.csv',
        onError: 'reject',
        maxRejects: 1,
        fields: { n: { type: 'integer' } },
      }),
    ).rejects.toMatchObject({ name: 'RejectLimitError' })
  })
  it('a mapRow failure goes through onError like a typing failure', async () => {
    const d = dir()
    writeFileSync(join(d, 'a.csv'), 'n\n1\n2\n')
    const profile = csvProfile()
    const failing = createFileEngine(
      {
        manifest: profile.manifest,
        plan: async (config: CsvConfig, ctx) => {
          const plan = await profile.plan(config, ctx)
          plan.streams[0]!.mapRow = (typed, raw) =>
            typed['n'] === '2'
              ? { file: raw.file.name, row: raw.row, column: 'n', reason: 'two' }
              : typed
          return plan
        },
      },
      { ...defaultFileDeps(), cwd: () => d },
    )
    const ctx = makeEngineContext({ sourceId: 'src' })
    const strict = failing.create({ path: 'a.csv' }, ctx)
    const [s] = await strict.discover()
    await expect(
      (async () => {
        for await (const b of strict.read(s!)) void b
      })(),
    ).rejects.toMatchObject({ name: 'FileParseError', row: 3, column: 'n' })
    const lenient = failing.create({ path: 'a.csv', onError: 'reject' }, ctx)
    const rows = []
    for await (const b of lenient.read(s!)) rows.push(...b.rows)
    expect(rows.map((r) => r.payload)).toEqual([{ n: '1' }])
    expect(lenient.stats().rows.rejected).toBe(1)
  })
  it('a null natural-key field is rejected like any other bad row, not a run-wide abort', async () => {
    const d = dir()
    writeFileSync(join(d, 'a.csv'), 'id,v\n1,a\n,b\n3,c\n')
    const { batches, engine } = await readAll(d, {
      path: 'a.csv',
      key: { fields: ['id'] },
      onError: 'reject',
    })
    expect(batches.flatMap((b) => b.rows).map((r) => r.payload['v'])).toEqual(['a', 'c'])
    expect(engine.stats().rows.rejected).toBe(1)
    await expect(readAll(d, { path: 'a.csv', key: { fields: ['id'] } })).rejects.toMatchObject({
      name: 'FileParseError',
      row: 3,
      column: 'id',
    })
  })
  it('discover() infers a schema and honours declared fields and schema.mode', async () => {
    const d = dir()
    writeFileSync(join(d, 'a.csv'), 'id,when,note\n1,05/01/2025,\n2,06/01/2025,x\n')
    const ctx = makeEngineContext({ sourceId: 'src' })
    const [s] = await engineIn(d)
      .create({ path: 'a.csv', fields: { id: { type: 'integer' } } }, ctx)
      .discover()
    expect(s!.schema).toEqual({
      type: 'object',
      properties: {
        id: { type: 'integer' },
        when: {
          type: 'string',
          format: 'date',
          'x-portara': {
            dominant: 'date',
            confidence: 1,
            count: 2,
            nulls: 0,
            ambiguous: true,
            patterns: ['MM/dd/yyyy', 'dd/MM/yyyy'].sort(),
          },
        },
        note: {
          type: ['string', 'null'],
          'x-portara': { dominant: 'string', confidence: 1, count: 2, nulls: 1, ambiguous: false },
        },
      },
    })
    const [declared] = await engineIn(d)
      .create(
        { path: 'a.csv', fields: { id: { type: 'integer' } }, schema: { mode: 'declared' } },
        ctx,
      )
      .discover()
    expect(declared!.schema).toEqual({ type: 'object', properties: { id: { type: 'integer' } } })
    expect(declared!.keyFields).toBeUndefined()
  })
  it('key.fields sets keyFields and a natural key; key.strategy is a ConfigError', async () => {
    const d = dir()
    writeFileSync(join(d, 'a.csv'), 'id\n1\n')
    const { stream, batches } = await readAll(d, { path: 'a.csv', key: { fields: ['id'] } })
    expect(stream.keyFields).toEqual(['id'])
    expect(batches[0]!.rows[0]!.meta.idempotencyKey).toMatch(/^[0-9a-f]{64}$/)
    await expect(
      readAll(d, { path: 'a.csv', key: { strategy: 'banking-tiered' } }),
    ).rejects.toMatchObject({ name: 'ConfigError' })
  })
  it('writes through the NDJSON sink with a file-watermark end cursor', async () => {
    const d = dir()
    writeFileSync(join(d, 'a.csv'), 'id\n1\n')
    const ctx = makeEngineContext({ sourceId: 'src' })
    const engine = csvEngine.create({ path: join(d, 'a.csv') }, ctx)
    const [stream] = await engine.discover()
    const out = join(ctx.workDir, 'out.ndjson')
    const end = await writeSourceToNdjson(engine, stream!, ctx, out)
    expect(end.cursor.kind).toBe('file-watermark')
    expect((await collectNdjson(out)).rows.length).toBe(1)
  })
})
