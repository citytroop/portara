import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  collectNdjson,
  NdjsonSink,
  NO_CURSOR,
  readNdjsonLines,
  type RowEnvelope,
  type RowFailure,
  validateNdjsonRecord,
} from '../src/index.js'

const row = (key: string): RowEnvelope => ({
  payload: { a: 1 },
  meta: {
    idempotencyKey: key,
    sourceId: 's',
    streamId: 'main',
    runId: 'r',
    batchId: 'b1',
    ordinal: 0,
    extractedAt: '2026-01-01T00:00:00.000Z',
  },
})
const failure: RowFailure = {
  row: row('k2'),
  stepId: '0:map',
  errorClass: 'terminal',
  message: 'cast failed: amount is not a decimal',
}

describe('failed records', () => {
  it('writes rows, failures and checkpoints with carried-over end time', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ndjson-'))
    const path = join(dir, 'failed.ndjson')
    const sink = await NdjsonSink.open(path)
    await sink.header({
      runId: 'r',
      sourceId: 's',
      stream: { name: 'main', supportsIncremental: false },
      startedAt: '2026-01-01T00:00:00.000Z',
    })
    await sink.row(row('k1'))
    await sink.failure(failure)
    const batch = await sink.checkpoint({
      batchId: 'b1',
      seq: 0,
      streamId: 'main',
      cursor: NO_CURSOR,
    })
    expect(batch.rowCount).toBe(1)
    expect(batch.failed).toBe(1)
    const end = await sink.end({ finishedAt: '2026-01-01T00:00:01.000Z' })
    expect(end).toMatchObject({
      rows: 1,
      failed: 1,
      batches: 1,
      finishedAt: '2026-01-01T00:00:01.000Z',
    })

    const collected = await collectNdjson(path)
    expect(collected.rows).toHaveLength(1)
    expect(collected.failures).toHaveLength(1)
    expect(collected.failures[0]?.stepId).toBe('0:map')
    expect(collected.complete).toBe(true)

    const text = await readFile(path, 'utf8')
    for (const line of text.trimEnd().split('\n')) {
      expect(validateNdjsonRecord(JSON.parse(line)).ok).toBe(true)
    }
  })

  it('failures after the last checkpoint are pending, not failures', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ndjson-'))
    const path = join(dir, 'interrupted.ndjson')
    const sink = await NdjsonSink.open(path)
    await sink.header({
      runId: 'r',
      sourceId: 's',
      stream: { name: 'main', supportsIncremental: false },
    })
    await sink.failure(failure)
    await sink.close() // no checkpoint, no end
    const collected = await collectNdjson(path)
    expect(collected.failures).toHaveLength(0)
    expect(collected.pendingFailures).toHaveLength(1)
    expect(collected.complete).toBe(false)
  })

  it('readNdjsonLines reads any line source', async () => {
    async function* lines() {
      yield '{"type":"header","format":"portara-ndjson","formatVersion":1,"runId":"r","sourceId":"s","stream":{"name":"main","supportsIncremental":false},"startedAt":"2026-01-01T00:00:00.000Z"}\n'
      yield '{"cursor":{"kind":"none","value":null},"finishedAt":"2026-01-01T00:00:01.000Z","rows":0,"batches":0,"type":"end"}\n'
    }
    const types: string[] = []
    for await (const rec of readNdjsonLines(lines(), 'stdin')) types.push(rec.type)
    expect(types).toEqual(['header', 'end'])
  })

  it('readNdjsonLines keeps a multibyte character split across Buffer chunks', async () => {
    const rowLine = JSON.stringify({
      type: 'row',
      row: { ...row('k1'), payload: { text: '\u20ac' } },
    })
    const bytes = Buffer.from(rowLine + '\n', 'utf8')
    const euro = bytes.indexOf(0xe2)
    async function* chunks() {
      yield bytes.subarray(0, euro + 1)
      yield bytes.subarray(euro + 1, euro + 2)
      yield bytes.subarray(euro + 2)
    }
    const recs = []
    for await (const rec of readNdjsonLines(chunks(), 'stdin')) recs.push(rec)
    expect(recs).toHaveLength(1)
    expect((recs[0] as { row: RowEnvelope }).row.payload).toEqual({ text: '\u20ac' })
  })
})
