import { describe, expect, it } from 'vitest'

import type { Row } from '../src/formats/tabular.js'
import type { FileRef, RawRecord } from '../src/plan.js'

import { tabularRecords } from '../src/formats/tabular.js'

const file: FileRef = { name: 'f.csv', path: '/f.csv', size: 1, mtime: 'm', hash: 'h' }
async function* rows(...r: Row[]): AsyncIterable<Row> {
  for (const x of r) yield x
}
async function all(it: AsyncIterable<unknown>): Promise<unknown[]> {
  const out: unknown[] = []
  for await (const x of it) out.push(x)
  return out
}
const base = { headerRow: 1, nullTokens: [''] }
const noop = (): void => undefined

describe('tabularRecords', () => {
  it('names cells by the header and applies null tokens', async () => {
    const out = (await all(
      tabularRecords(
        rows({ row: 1, cells: ['a', 'b'] }, { row: 2, cells: ['1', ''] }),
        base,
        undefined,
        file,
        noop,
      ),
    )) as RawRecord[]
    expect(out).toEqual([{ values: { a: '1', b: null }, file, row: 2 }])
  })
  it('ignores rows above headerRow and skips empty rows, counting them', async () => {
    let empty = 0
    const out = await all(
      tabularRecords(
        rows(
          { row: 1, cells: ['Title'] },
          { row: 2, cells: [] },
          { row: 3, cells: ['a'] },
          { row: 4, cells: [' '] },
          { row: 5, cells: ['x'] },
        ),
        { ...base, headerRow: 3 },
        undefined,
        file,
        () => empty++,
      ),
    )
    expect(out).toEqual([{ values: { a: 'x' }, file, row: 5 }])
    expect(empty).toBe(1)
  })
  it('drops an empty-header column when its cells are empty; a value under it is a failure', async () => {
    const out = await all(
      tabularRecords(
        rows(
          { row: 1, cells: ['a', ''] },
          { row: 2, cells: ['1', ''] },
          { row: 3, cells: ['2', 'stray'] },
        ),
        base,
        undefined,
        file,
        noop,
      ),
    )
    expect(out[0]).toEqual({ values: { a: '1' }, file, row: 2 })
    expect(out[1]).toEqual({
      file: 'f.csv',
      row: 3,
      column: '2',
      reason: 'value under an empty header',
    })
  })
  it('a short row is a failure unless relaxColumnCount; a long row always is', async () => {
    const strict = await all(
      tabularRecords(
        rows(
          { row: 1, cells: ['a', 'b'] },
          { row: 2, cells: ['1'] },
          { row: 3, cells: ['1', '2', '3'] },
        ),
        base,
        undefined,
        file,
        noop,
      ),
    )
    expect(strict).toEqual([
      { file: 'f.csv', row: 2, reason: 'expected 2 cells, got 1' },
      { file: 'f.csv', row: 3, reason: 'expected 2 cells, got 3' },
    ])
    const relaxed = await all(
      tabularRecords(
        rows({ row: 1, cells: ['a', 'b'] }, { row: 2, cells: ['1'] }),
        { ...base, relaxColumnCount: true },
        undefined,
        file,
        noop,
      ),
    )
    expect(relaxed).toEqual([{ values: { a: '1', b: null }, file, row: 2 }])
  })
  it('duplicate header names are a failure unless columns overrides', async () => {
    const dup = await all(
      tabularRecords(
        rows({ row: 1, cells: ['a', 'a'] }, { row: 2, cells: ['1', '2'] }),
        base,
        undefined,
        file,
        noop,
      ),
    )
    expect(dup).toEqual([{ file: 'f.csv', row: 1, reason: 'duplicate header name "a"' }])
    const over = await all(
      tabularRecords(
        rows({ row: 1, cells: ['a', 'a'] }, { row: 2, cells: ['1', '2'] }),
        { ...base, columns: ['x', 'y'] },
        undefined,
        file,
        noop,
      ),
    )
    expect(over).toEqual([{ values: { x: '1', y: '2' }, file, row: 2 }])
  })
  it('headerRow 0 uses columns and starts data at row 1', async () => {
    const out = await all(
      tabularRecords(
        rows({ row: 1, cells: ['1', '2'] }),
        { ...base, headerRow: 0, columns: ['x', 'y'] },
        undefined,
        file,
        noop,
      ),
    )
    expect(out).toEqual([{ values: { x: '1', y: '2' }, file, row: 1 }])
  })
  it('locates the header by required names within searchRows', async () => {
    const out = await all(
      tabularRecords(
        rows(
          { row: 1, cells: ['Statement'] },
          { row: 2, cells: ['Date', 'Amount'] },
          { row: 3, cells: ['d', '1'] },
        ),
        base,
        { required: ['Date', 'Amount'], searchRows: 20 },
        file,
        noop,
      ),
    )
    expect(out).toEqual([{ values: { Date: 'd', Amount: '1' }, file, row: 3 }])
    const none = await all(
      tabularRecords(
        rows({ row: 1, cells: ['x'] }),
        base,
        { required: ['Date'], searchRows: 20 },
        file,
        noop,
      ),
    )
    expect(none).toEqual([
      { file: 'f.csv', row: 1, reason: 'no header row with columns Date in the first 20 rows' },
    ])
  })
  it('a fixed headerRow beyond the last row is a failure; an empty file is not', async () => {
    const past = await all(
      tabularRecords(
        rows({ row: 1, cells: ['a'] }, { row: 2, cells: ['1'] }),
        { ...base, headerRow: 7 },
        undefined,
        file,
        noop,
      ),
    )
    expect(past).toEqual([
      { file: 'f.csv', row: 2, reason: 'headerRow 7 is beyond the last row (2)' },
    ])
    expect(
      await all(tabularRecords(rows(), { ...base, headerRow: 7 }, undefined, file, noop)),
    ).toEqual([])
  })
  it('a file with no rows yields nothing', async () => {
    expect(await all(tabularRecords(rows(), base, undefined, file, noop))).toEqual([])
  })
  it('keeps native JSON types from a typed reader (xlsx numbers)', async () => {
    const out = await all(
      tabularRecords(
        rows({ row: 1, cells: ['n'] }, { row: 2, cells: [12.5] }),
        base,
        undefined,
        file,
        noop,
      ),
    )
    expect(out).toEqual([{ values: { n: 12.5 }, file, row: 2 }])
  })
})
