import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { FileRef, FormatSpec } from '../src/plan.js'

import { csvRows } from '../src/formats/csv.js'

const spec: Extract<FormatSpec, { kind: 'csv' }> = {
  kind: 'csv',
  encoding: 'utf-8',
  delimiter: ',',
  quote: '"',
  escape: '"',
  headerRow: 1,
  nullTokens: [''],
  relaxColumnCount: false,
}

function fileOf(content: string | Buffer): FileRef {
  const d = mkdtempSync(join(tmpdir(), 'portara-csv-'))
  const path = join(d, 'f.csv')
  writeFileSync(path, content)
  return { name: 'f.csv', path, size: 1, mtime: 'm', hash: 'h' }
}
async function all(it: AsyncIterable<unknown>): Promise<unknown[]> {
  const out: unknown[] = []
  for await (const x of it) out.push(x)
  return out
}

describe('csvRows', () => {
  it('yields physical rows with 1-based line numbers', async () => {
    expect(await all(csvRows(fileOf('a,b\n1,2\n'), spec))).toEqual([
      { row: 1, cells: ['a', 'b'] },
      { row: 2, cells: ['1', '2'] },
    ])
  })
  it('csv: last row without a trailing newline', async () => {
    expect(await all(csvRows(fileOf('a,b\n1,2'), spec))).toEqual([
      { row: 1, cells: ['a', 'b'] },
      { row: 2, cells: ['1', '2'] },
    ])
  })
  it('keeps quoted line breaks and doubled quotes; the row is the record start line', async () => {
    expect(await all(csvRows(fileOf('a\n"x\ny"\n"say ""hi"""\n'), spec))).toEqual([
      { row: 1, cells: ['a'] },
      { row: 2, cells: ['x\ny'] },
      { row: 4, cells: ['say "hi"'] },
    ])
  })
  it('accepts mixed CRLF and LF and a semicolon delimiter', async () => {
    expect(await all(csvRows(fileOf('a;b\r\n1;2\n3;4\r\n'), { ...spec, delimiter: ';' }))).toEqual([
      { row: 1, cells: ['a', 'b'] },
      { row: 2, cells: ['1', '2'] },
      { row: 3, cells: ['3', '4'] },
    ])
  })
  it('an empty line is an empty row (the tabular pipeline counts it)', async () => {
    expect(await all(csvRows(fileOf('a\n\n1\n'), spec))).toEqual([
      { row: 1, cells: ['a'] },
      { row: 2, cells: [] },
      { row: 3, cells: ['1'] },
    ])
  })
  it('an unclosed quote is a FileParseError (structural; never a reject)', async () => {
    await expect(all(csvRows(fileOf('a\n"x\n'), spec))).rejects.toMatchObject({
      name: 'FileParseError',
    })
  })
  it('decodes windows-1253 through the declared encoding', async () => {
    const rows = await all(
      csvRows(fileOf(Buffer.from([0x61, 0x0a, 0xc1, 0xe8, 0xde, 0xed, 0xe1, 0x0a])), {
        ...spec,
        encoding: 'windows-1253',
      }),
    )
    expect(rows).toEqual([
      { row: 1, cells: ['a'] },
      { row: 2, cells: ['Αθήνα'] },
    ])
  })
})
