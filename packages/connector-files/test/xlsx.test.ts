import { buildXlsx, type WorkbookSpec } from '@portara-io/testkit'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { FileRef, FormatSpec } from '../src/plan.js'

import { xlsxRows } from '../src/formats/xlsx.js'

const spec: Extract<FormatSpec, { kind: 'xlsx' }> = {
  kind: 'xlsx',
  sheet: 1,
  maxSharedStringsBytes: 67_108_864,
  headerRow: 1,
  nullTokens: [''],
}

function fileOf(wb: WorkbookSpec | Uint8Array): FileRef {
  const d = mkdtempSync(join(tmpdir(), 'portara-xlsx-'))
  const path = join(d, 'f.xlsx')
  writeFileSync(path, wb instanceof Uint8Array ? wb : buildXlsx(wb))
  return { name: 'f.xlsx', path, size: 1, mtime: 'm', hash: 'h' }
}
async function all(it: AsyncIterable<unknown>): Promise<unknown[]> {
  const out: unknown[] = []
  for await (const x of it) out.push(x)
  return out
}
const one = (rows: WorkbookSpec['sheets'][number]['rows']): WorkbookSpec => ({
  sheets: [{ name: 'S', rows }],
})

describe('xlsxRows', () => {
  it('reads shared strings, numbers, booleans, dates and inline strings', async () => {
    const rows = await all(
      xlsxRows(
        fileOf(
          one([
            ['a', 1.5, true, { date: '2025-01-05' }, { inline: 'in' }],
            ['b', 2, false, { date: '2025-01-05T12:00:00Z' }, null],
          ]),
        ),
        spec,
      ),
    )
    expect(rows).toEqual([
      { row: 1, cells: ['a', 1.5, true, '2025-01-05', 'in'] },
      // A trailing empty cell is dropped, like the padded cells of an export.
      { row: 2, cells: ['b', 2, false, '2025-01-05T12:00:00.000Z'] },
    ])
  })
  it('concatenates rich text runs', async () => {
    expect(await all(xlsxRows(fileOf(one([[{ rich: ['Hello ', 'World'] }]])), spec))).toEqual([
      { row: 1, cells: ['Hello World'] },
    ])
  })
  it('reads a sheet stored before shared strings, and one stored after', async () => {
    for (const sharedStringsFirst of [false, true]) {
      expect(await all(xlsxRows(fileOf({ ...one([['x']]), sharedStringsFirst }), spec))).toEqual([
        { row: 1, cells: ['x'] },
      ])
    }
  })
  it('honours the 1904 date system', async () => {
    expect(
      await all(xlsxRows(fileOf({ ...one([[{ date: '2025-01-01' }]]), date1904: true }), spec)),
    ).toEqual([{ row: 1, cells: ['2025-01-01'] }])
  })
  it('uses a formula result and fails on a formula without one or an error cell', async () => {
    expect(await all(xlsxRows(fileOf(one([[{ formula: 'A2*2', result: 4 }]])), spec))).toEqual([
      { row: 1, cells: [4] },
    ])
    await expect(all(xlsxRows(fileOf(one([[{ formula: 'A2*2' }]])), spec))).rejects.toMatchObject({
      name: 'FileParseError',
      row: 1,
      column: 'A',
    })
    await expect(all(xlsxRows(fileOf(one([[{ error: '#N/A' }]])), spec))).rejects.toMatchObject({
      name: 'FileParseError',
      row: 1,
      column: 'A',
    })
  })
  it('selects a sheet by name or index; a missing sheet is a ConfigError; hidden sheets read by name', async () => {
    const wb: WorkbookSpec = {
      sheets: [
        { name: 'First', rows: [['1']] },
        { name: 'Second', rows: [['2']], hidden: true },
      ],
    }
    expect(await all(xlsxRows(fileOf(wb), { ...spec, sheet: 'Second' }))).toEqual([
      { row: 1, cells: ['2'] },
    ])
    expect(await all(xlsxRows(fileOf(wb), { ...spec, sheet: 2 }))).toEqual([
      { row: 1, cells: ['2'] },
    ])
    await expect(all(xlsxRows(fileOf(wb), { ...spec, sheet: 'Nope' }))).rejects.toMatchObject({
      name: 'ConfigError',
    })
  })
  it('yields padded empty rows as empty and drops trailing empty cells; no dimension needed', async () => {
    const rows = await all(
      xlsxRows(
        fileOf({
          sheets: [{ name: 'S', rows: [['a']], padRowsTo: 3, padColumnsTo: 4, noDimension: true }],
        }),
        spec,
      ),
    )
    expect(rows).toEqual([
      { row: 1, cells: ['a'] },
      { row: 2, cells: [] },
      { row: 3, cells: [] },
    ])
  })
  it('fails closed when shared strings exceed the limit', async () => {
    await expect(
      all(xlsxRows(fileOf(one([['a']])), { ...spec, maxSharedStringsBytes: 10 })),
    ).rejects.toMatchObject({
      name: 'FileParseError',
      reason: expect.stringContaining('shared strings') as string,
    })
  })
  it('a file that is not a zip is a FileParseError naming the likely cause', async () => {
    await expect(
      all(xlsxRows(fileOf(new TextEncoder().encode('not a zip')), spec)),
    ).rejects.toMatchObject({
      name: 'FileParseError',
      reason: expect.stringContaining('not an .xlsx zip') as string,
    })
  })
})
