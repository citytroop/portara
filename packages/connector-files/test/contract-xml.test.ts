import type { SourceBatch, StreamDescriptor } from '@portara-io/core'

import { makeEngineContext, sourceEngineContract } from '@portara-io/testkit'
import { describe, expect, it } from 'vitest'

import { createFileEngine, xmlProfile } from '../src/engine.js'
import { defaultFileDeps } from '../src/files/resolve.js'
import { dirWith, readAll } from './helpers/run.js'

const row = (id: number, v: string): string => `<Row><Id>${id}</Id><V>${v}</V></Row>`
const d = dirWith({
  'a.xml': `<Rows>${row(1, 'x')}${row(1, 'x')}${row(2, 'y')}</Rows>`,
  'b.xml': `<Rows>${row(3, 'z')}</Rows>`,
})

sourceEngineContract({ describe, it, expect }, () => ({
  module: createFileEngine(xmlProfile(), { ...defaultFileDeps(), cwd: () => d }),
  config: { path: '*.xml', batchSize: 2, stream: 'rows', options: { records: 'Rows/Row' } },
  expectedStreams: ['rows'],
}))

describe('xml engine', () => {
  it('a declared field a record leaves out is skipped; a mapped one is null', async () => {
    const dir = dirWith({
      'a.xml': '<Rows><Row><Id>1</Id><Amt>2.50</Amt></Row><Row><Id>2</Id></Row></Rows>',
    })
    const typed = await readAll(xmlProfile(), dir, {
      path: 'a.xml',
      options: { records: 'Rows/Row' },
      fields: { Amt: { type: 'decimal' } },
    })
    expect(typed.rows.map((r) => r.payload)).toEqual([{ Id: '1', Amt: '2.50' }, { Id: '2' }])
    const mapped = await readAll(xmlProfile(), dir, {
      path: 'a.xml',
      options: { records: 'Rows/Row' },
      fieldMap: { id: 'Id', amount: 'Amt' },
    })
    expect(mapped.rows.map((r) => r.payload)).toEqual([
      { id: '1', amount: '2.50' },
      { id: '2', amount: null },
    ])
  })
  it('an empty parent ends the run with zero rows and the file in the watermark', async () => {
    const dir = dirWith({ 'a.xml': '<Rows/>' })
    const { rows, batches } = await readAll(xmlProfile(), dir, {
      path: 'a.xml',
      options: { records: 'Rows/Row' },
    })
    expect(rows).toEqual([])
    expect((batches.at(-1)?.cursor.value as { name: string }[]).map((f) => f.name)).toEqual([
      'a.xml',
    ])
  })
  it('a records path that matches nothing under a parent with other elements fails the run; the file stays out of the watermark', async () => {
    const dir = dirWith({ 'a.xml': '<Rows><Row><Id>1</Id></Row></Rows>' })
    const engine = createFileEngine(xmlProfile(), { ...defaultFileDeps(), cwd: () => dir }).create(
      { path: 'a.xml', options: { records: 'Rows/Rw' } },
      makeEngineContext({ sourceId: 'src' }),
    )
    const batches: SourceBatch[] = []
    await expect(
      (async () => {
        const [stream] = await engine.discover()
        for await (const b of engine.read(stream as StreamDescriptor)) batches.push(b)
      })(),
    ).rejects.toMatchObject({ name: 'FileParseError' })
    expect(batches.flatMap((b) => (b.cursor.value ?? []) as unknown[])).toEqual([])
  })
})
