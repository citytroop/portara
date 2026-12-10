import { DestinationWriteError, KEY_COLUMN, type WriteDisposition } from '@portara-io/core'
import { describe, expect, it } from 'vitest'

import { memoryDestination } from '../src/index.js'

const env = (k: string, n: number) => ({
  payload: { n },
  meta: {
    idempotencyKey: k,
    sourceId: 's',
    streamId: 't',
    runId: 'r',
    batchId: 'b',
    ordinal: n,
    extractedAt: '2026-01-01T00:00:00Z',
  },
})
const schema = { type: 'object', properties: { n: { type: 'integer' } } }
const MERGE: WriteDisposition = { mode: 'merge', keys: [KEY_COLUMN] }

describe('memoryDestination', () => {
  it('prepare executes exactly diff().statements', async () => {
    const d = memoryDestination()
    const diff = await d.diff('t', schema, MERGE)
    expect(diff.createTable).toBe(true)
    await d.prepare('t', schema, MERGE)
    expect(d.executed).toEqual(diff.statements)
    expect((await d.diff('t', schema, MERGE)).statements).toEqual([])
  })
  it('merge twice is idempotent; append duplicate throws row-scope', async () => {
    const d = memoryDestination()
    await d.prepare('t', schema, MERGE)
    await d.writeBatch('t', [env('k1', 1)], MERGE)
    await d.writeBatch('t', [env('k1', 2)], MERGE)
    expect(await d.count('t')).toBe(1)
    expect(d.tables.get('t')!.get('k1')).toMatchObject({ n: 2 })
    await expect(d.writeBatch('t', [env('k1', 3)], { mode: 'append' })).rejects.toThrow(
      DestinationWriteError,
    )
  })
  it('replace commits atomically and rolls back (Review Focus 5)', async () => {
    const d = memoryDestination()
    await d.prepare('t', schema, MERGE)
    await d.writeBatch('t', [env('old', 0)], MERGE)
    await d.finish!('commit')
    await d.writeBatch('t', [env('new', 1)], { mode: 'replace' })
    await d.finish!('rollback')
    expect([...d.tables.get('t')!.keys()]).toEqual(['old'])
  })
  it('replace swaps the table in only on commit', async () => {
    const d = memoryDestination()
    await d.prepare('t', schema, MERGE)
    await d.writeBatch('t', [env('old', 0)], MERGE)
    await d.writeBatch('t', [env('new', 1)], { mode: 'replace' })
    expect(await d.count('t')).toBe(1)
    await d.finish!('commit')
    expect([...d.tables.get('t')!.keys()]).toEqual(['new'])
    expect(d.finished).toBe('commit')
  })
  it('failOn fails the whole batch at row scope', async () => {
    const d = memoryDestination({
      failOn: (r) => (r.meta.idempotencyKey === 'bad' ? 'poison' : undefined),
    })
    await d.prepare('t', schema, MERGE)
    const err = await d.writeBatch('t', [env('ok', 1), env('bad', 2)], MERGE).catch((e) => e)
    expect(err).toBeInstanceOf(DestinationWriteError)
    expect(err).toMatchObject({ message: 'poison', scope: 'row' })
    expect(await d.count('t')).toBe(0)
  })
  it('merge on payload keys upserts the matching row', async () => {
    const d = memoryDestination()
    const by: WriteDisposition = { mode: 'merge', keys: ['n'] }
    await d.prepare('t', schema, by)
    await d.writeBatch('t', [env('a', 1)], by)
    await d.writeBatch('t', [env('b', 1)], by)
    expect(await d.count('t')).toBe(1)
  })
  it('diff reports added and widened columns against an existing table', async () => {
    const d = memoryDestination({ existing: { [KEY_COLUMN]: 'string', n: 'integer' } })
    const wide = { type: 'object', properties: { n: { type: 'number' }, m: { type: 'string' } } }
    const diff = await d.diff('t', wide, MERGE)
    expect(diff.createTable).toBe(false)
    expect(diff.addColumns).toEqual([{ name: 'm', type: 'string' }])
    expect(diff.alterColumns).toEqual([{ name: 'n', from: 'integer', to: 'number' }])
    await d.prepare('t', wide, MERGE)
    expect(d.executed).toEqual(diff.statements)
    expect((await d.diff('t', wide, MERGE)).statements).toEqual([])
  })
})
