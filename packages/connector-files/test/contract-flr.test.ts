import { sourceEngineContract } from '@portara-io/testkit'
import { describe, expect, it } from 'vitest'

import { createFileEngine, flrProfile } from '../src/engine.js'
import { defaultFileDeps } from '../src/files/resolve.js'
import { dirWith, readAll } from './helpers/run.js'

const columns = [
  { name: 'id', start: 1, length: 2 },
  { name: 'v', start: 3, length: 2 },
]
// Two files, small batches, and exact repeats: per-file occurrence keys,
// mid-file watermarks and the resume subset/superset rule.
const d = dirWith({ 'a.txt': '01 x\n01 x\n02 y\n', 'b.txt': '03 z\n' })

sourceEngineContract({ describe, it, expect }, () => ({
  module: createFileEngine(flrProfile(), { ...defaultFileDeps(), cwd: () => d }),
  config: { path: '*.txt', batchSize: 2, stream: 'rows', options: { columns } },
  expectedStreams: ['rows'],
}))

describe('flr engine', () => {
  it('flr: an empty file gives zero rows, one batch, and enters the watermark', async () => {
    const dir = dirWith({ 'empty.txt': '' })
    const { rows, batches, engine } = await readAll(flrProfile(), dir, {
      path: 'empty.txt',
      options: { columns },
    })
    expect(rows).toEqual([])
    expect(batches).toHaveLength(1)
    expect((batches[0]?.cursor.value as { name: string }[]).map((f) => f.name)).toEqual([
      'empty.txt',
    ])
    expect(engine.stats().rows).toEqual({ emitted: 0, empty: 0, rejected: 0, skipped: 0 })
  })
  it('config mistakes are ConfigErrors: a duplicate column name, no recordLength without line breaks', async () => {
    const dir = dirWith({ 'a.txt': '01 x\n' })
    await expect(
      readAll(flrProfile(), dir, {
        path: 'a.txt',
        options: { columns: [columns[0]!, { ...columns[1]!, name: 'id' }] },
      }),
    ).rejects.toMatchObject({ name: 'ConfigError' })
    await expect(
      readAll(flrProfile(), dir, {
        path: 'a.txt',
        options: { columns, recordSeparator: 'none' },
      }),
    ).rejects.toMatchObject({ name: 'ConfigError' })
  })
})
