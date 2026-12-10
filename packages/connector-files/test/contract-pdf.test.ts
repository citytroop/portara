import { buildPdf, sourceEngineContract } from '@portara-io/testkit'
import { describe, expect, it } from 'vitest'

import { createFileEngine, parsePages, pdfProfile } from '../src/engine.js'
import { defaultFileDeps } from '../src/files/resolve.js'
import { head, OPTIONS, PAGE_1, PAGE_2, PAGE_3, row } from './fixtures/pdf.js'
import { dirWith, readAll } from './helpers/run.js'

// Two files, small batches, and exact repeats: per-file occurrence keys,
// mid-file watermarks and the resume subset/superset rule.
const d = dirWith({
  'a.pdf': buildPdf([
    {
      texts: [
        ...head(100),
        ...row(120, '01/02/2026', 'SAME', '1.00'),
        ...row(140, '01/02/2026', 'SAME', '1.00'),
        ...row(160, '02/02/2026', 'OTHER', '2.00'),
      ],
    },
  ]),
  'b.pdf': buildPdf([{ texts: [...head(100), ...row(120, '03/02/2026', 'THIRD', '3.00')] }]),
})

sourceEngineContract({ describe, it, expect }, () => ({
  module: createFileEngine(pdfProfile(), { ...defaultFileDeps(), cwd: () => d }),
  config: { path: '*.pdf', batchSize: 2, stream: 'rows', options: OPTIONS },
  expectedStreams: ['rows'],
}))

describe('pdf engine', () => {
  it('stats count the pages read and the pages without the header', async () => {
    const dir = dirWith({
      'a.pdf': buildPdf([{ texts: PAGE_1 }, { texts: PAGE_2 }, { texts: PAGE_3 }]),
    })
    const { rows, engine } = await readAll(pdfProfile(), dir, { path: 'a.pdf', options: OPTIONS })
    expect(rows).toHaveLength(3)
    expect(engine.stats().pages).toEqual({ read: 3, withoutHeader: 1 })
  })
  it.each([
    ['overlapping columns', { columns: [OPTIONS.columns[0]!, { name: 'X', from: 90, to: 200 }] }],
    [
      'a duplicate column name',
      { columns: [OPTIONS.columns[0]!, { name: 'Date', from: 95, to: 200 }] },
    ],
    ['from not below to', { columns: [{ name: 'Date', from: 95, to: 40 }] }],
    ['a rowAnchor that is not a column', { rowAnchor: 'Nope' }],
    ['a bad ignoreLines pattern', { ignoreLines: ['('] }],
    ['a bad endBefore pattern', { endBefore: '(' }],
    ['an area with bottom above top', { area: { top: 500, bottom: 100 } }],
    ['a bad page range', { pages: '5-2' }],
  ])('ConfigError before any file is read: %s', async (_name, patch) => {
    const dir = dirWith({ 'a.pdf': buildPdf([{ texts: PAGE_1 }]) })
    await expect(
      readAll(pdfProfile(), dir, { path: 'a.pdf', options: { ...OPTIONS, ...patch } }),
    ).rejects.toMatchObject({ name: 'ConfigError' })
  })
})

describe('parsePages', () => {
  it('reads all, a number, a list and ranges', () => {
    expect(parsePages(undefined)).toBeUndefined()
    expect(parsePages('all')).toBeUndefined()
    expect(parsePages(3)).toEqual([3])
    expect(parsePages('1,3-5, 4')).toEqual([1, 3, 4, 5])
  })
  it('rejects page 0, a reversed range and anything else', () => {
    for (const bad of ['0', '5-2', 'x', '1-', '']) {
      expect(() => parsePages(bad)).toThrowError(expect.objectContaining({ name: 'ConfigError' }))
    }
  })
})
