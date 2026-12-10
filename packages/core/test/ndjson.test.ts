import { appendFile, mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  collectNdjson,
  contentHashKey,
  type Cursor,
  type EngineContext,
  NdjsonSink,
  NdjsonTruncatedError,
  newBatchId,
  noopLogger,
  readNdjson,
  type RowEnvelope,
  type SourceBatch,
  type SourceEngine,
  type StreamDescriptor,
  validateNdjsonRecord,
  writeSourceToNdjson,
} from '../src/index.js'

const stream: StreamDescriptor = { name: 'tx', supportsIncremental: true, cursorField: 'date' }
const ctx: EngineContext = {
  runId: '01J0000000000000000000RUN0',
  sourceId: 'bank',
  workDir: '/tmp/.portara',
  now: () => new Date('2026-09-23T10:00:00.000Z'),
  logger: noopLogger,
}

function makeBatch(seq: number, payloads: Record<string, unknown>[], cursor: Cursor): SourceBatch {
  const batchId = newBatchId()
  const rows: RowEnvelope[] = payloads.map((payload, i) => ({
    payload: payload as RowEnvelope['payload'],
    meta: {
      idempotencyKey: contentHashKey(payload, stream.name),
      sourceId: ctx.sourceId,
      streamId: stream.name,
      runId: ctx.runId,
      batchId,
      ordinal: seq * 100 + i,
      extractedAt: ctx.now().toISOString(),
    },
  }))
  return { batchId, seq, streamId: stream.name, rows, cursor }
}

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'portara-ndjson-'))
})
afterEach(() => undefined)

describe('NdjsonSink → readNdjson round trip', () => {
  it('preserves rows, batches and cursors, and ends with a newline', async () => {
    const path = join(dir, 'out.ndjson')
    const sink = await NdjsonSink.open(path)
    await sink.header({ runId: ctx.runId, sourceId: ctx.sourceId, stream })
    const b0 = makeBatch(0, [{ id: 1 }, { id: 2 }], { kind: 'keyset', value: 2 })
    const b1 = makeBatch(1, [{ id: 3 }], { kind: 'keyset', value: 3 })
    const b2 = makeBatch(2, [], { kind: 'keyset', value: 3 })
    await sink.batch(b0)
    await sink.batch(b1)
    await sink.batch(b2)
    const end = await sink.end()

    expect(end).toMatchObject({
      type: 'end',
      rows: 3,
      batches: 3,
      cursor: { kind: 'keyset', value: 3 },
    })

    const text = await readFile(path, 'utf8')
    expect(text.endsWith('\n')).toBe(true)
    expect(text.split('\n').filter(Boolean)).toHaveLength(1 + 3 + 3 + 1)
    expect(JSON.parse(text.split('\n')[0]!)).toMatchObject({
      type: 'header',
      format: 'portara-ndjson',
      formatVersion: 1,
      stream: { name: 'tx' },
    })

    const collected = await collectNdjson(path)
    expect(collected.header?.runId).toBe(ctx.runId)
    expect(collected.rows.map((r) => r.payload)).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }])
    expect(collected.rows.map((r) => r.meta.idempotencyKey)).toEqual(
      [...b0.rows, ...b1.rows].map((r) => r.meta.idempotencyKey),
    )
    expect(collected.batches.map((b) => [b.seq, b.rowCount, b.cursor])).toEqual([
      [0, 2, { kind: 'keyset', value: 2 }],
      [1, 1, { kind: 'keyset', value: 3 }],
      [2, 0, { kind: 'keyset', value: 3 }],
    ])
    expect(collected.end).toEqual(end)
    expect(collected.truncated).toBe(false)
    expect(collected.complete).toBe(true)
    expect(collected.pending).toEqual([])
  })

  it('writes lines that validate against ndjson-record.schema.json', async () => {
    const path = join(dir, 'schema.ndjson')
    const sink = await NdjsonSink.open(path)
    await sink.header({ runId: ctx.runId, sourceId: ctx.sourceId, stream })
    await sink.batch(
      makeBatch(0, [{ id: 1, nested: { a: [1, 'x', null] } }], { kind: 'keyset', value: 1 }),
    )
    await sink.end()
    const lines = (await readFile(path, 'utf8')).split('\n').filter(Boolean)
    expect(lines).toHaveLength(4)
    for (const line of lines) {
      const res = validateNdjsonRecord(JSON.parse(line))
      expect(res.ok, res.ok ? '' : `${line}\n${JSON.stringify(res.errors)}`).toBe(true)
    }
  })

  it('separates rows after the last batch checkpoint into pending', async () => {
    const path = join(dir, 'pending.ndjson')
    const sink = await NdjsonSink.open(path)
    await sink.header({ runId: ctx.runId, sourceId: ctx.sourceId, stream })
    const committed = makeBatch(0, [{ id: 1 }, { id: 2 }], { kind: 'keyset', value: 2 })
    await sink.batch(committed)
    await sink.close()
    // Simulate a crash after two rows of the next batch were written but before its batch line.
    const orphan = makeBatch(1, [{ id: 3 }, { id: 4 }], { kind: 'keyset', value: 4 })
    for (const row of orphan.rows)
      await appendFile(path, JSON.stringify({ type: 'row', row }) + '\n')

    const collected = await collectNdjson(path)
    expect(collected.rows.map((r) => r.payload)).toEqual([{ id: 1 }, { id: 2 }])
    expect(collected.pending.map((r) => r.payload)).toEqual([{ id: 3 }, { id: 4 }])
    expect(collected.complete).toBe(false)
    expect(collected.truncated).toBe(false)
  })

  it('drops undefined payload fields instead of failing', async () => {
    const path = join(dir, 'undef.ndjson')
    const sink = await NdjsonSink.open(path)
    await sink.header({ runId: ctx.runId, sourceId: ctx.sourceId, stream })
    await sink.batch(makeBatch(0, [{ a: 1, b: undefined }], { kind: 'none', value: null }))
    await sink.end()
    const { rows } = await collectNdjson(path)
    expect(rows[0]!.payload).toEqual({ a: 1 })
  })
})

describe('readNdjson on a truncated file', () => {
  it('yields every complete record, then throws NdjsonTruncatedError', async () => {
    const path = join(dir, 'trunc.ndjson')
    const sink = await NdjsonSink.open(path)
    await sink.header({ runId: ctx.runId, sourceId: ctx.sourceId, stream })
    await sink.batch(makeBatch(0, [{ id: 1 }], { kind: 'keyset', value: 1 }))
    await sink.close()
    await appendFile(path, '{"type":"row","row":{"pay')

    const seen: string[] = []
    await expect(async () => {
      for await (const rec of readNdjson(path)) seen.push(rec.type)
    }).rejects.toThrow(NdjsonTruncatedError)
    expect(seen).toEqual(['header', 'row', 'batch'])
  })

  it('collectNdjson reports truncated: true when tolerated', async () => {
    const path = join(dir, 'trunc2.ndjson')
    const sink = await NdjsonSink.open(path)
    await sink.header({ runId: ctx.runId, sourceId: ctx.sourceId, stream })
    await sink.batch(makeBatch(0, [{ id: 1 }], { kind: 'keyset', value: 1 }))
    await sink.close()
    await appendFile(path, '{"type":"row"')

    await expect(collectNdjson(path)).rejects.toThrow(NdjsonTruncatedError)
    const tolerant = await collectNdjson(path, { tolerateTruncation: true })
    expect(tolerant.truncated).toBe(true)
    expect(tolerant.rows).toHaveLength(1)
    expect(tolerant.end).toBeUndefined()
  })
})

describe('writeSourceToNdjson', () => {
  it('drains an engine stream into a file and returns the end record', async () => {
    const engine: SourceEngine = {
      discover: async () => [stream],
      async *read(_s, cursor) {
        const start = cursor?.kind === 'keyset' ? Number(cursor.value) : 0
        yield makeBatch(0, [{ id: start + 1 }, { id: start + 2 }], {
          kind: 'keyset',
          value: start + 2,
        })
        yield makeBatch(1, [{ id: start + 3 }], { kind: 'keyset', value: start + 3 })
      },
    }
    const path = join(dir, 'engine.ndjson')
    const end = await writeSourceToNdjson(engine, stream, ctx, path)
    expect(end).toMatchObject({ rows: 3, batches: 2, cursor: { kind: 'keyset', value: 3 } })

    const resumed = await writeSourceToNdjson(engine, stream, ctx, join(dir, 'resumed.ndjson'), {
      cursor: { kind: 'keyset', value: 3 },
    })
    expect(resumed.cursor).toEqual({ kind: 'keyset', value: 6 })
    const { rows } = await collectNdjson(join(dir, 'resumed.ndjson'))
    expect(rows.map((r) => r.payload)).toEqual([{ id: 4 }, { id: 5 }, { id: 6 }])
  })
})
