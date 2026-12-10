import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { FileRef, FormatSpec } from '../src/plan.js'

import { flrRecords } from '../src/formats/flr.js'
import { dirWith } from './helpers/run.js'

type FlrSpec = Extract<FormatSpec, { kind: 'flr' }>

const base: FlrSpec = {
  kind: 'flr',
  encoding: 'utf-8',
  recordSeparator: 'newline',
  skipLines: 0,
  skipFooterLines: 0,
  columns: [
    { name: 'type', start: 1, length: 1 },
    { name: 'id', start: 2, length: 4 },
    { name: 'name', start: 6, length: 6 },
  ],
  relaxLineLength: false,
  nullTokens: [''],
}

async function all(body: string | Uint8Array, spec: FlrSpec) {
  const d = dirWith({ 'a.txt': body })
  const file: FileRef = { name: 'a.txt', path: join(d, 'a.txt'), size: 0, mtime: '', hash: '' }
  let empty = 0
  let skipped = 0
  const out: unknown[] = []
  for await (const r of flrRecords(
    file,
    spec,
    () => empty++,
    () => skipped++,
  )) {
    out.push(
      'values' in r
        ? { row: r.row, ...r.values }
        : { fail: r.row, column: r.column, reason: r.reason },
    )
  }
  return { out, empty, skipped }
}

describe('flrRecords', () => {
  it('skips by position, counts blank records, filters by marker, slices and trims columns', async () => {
    const body = 'HFILE 2026\r\nD0001Ada   \nD0002      \n\nX9999note  \nD0003Bo\nT0003\n'
    const r = await all(body, {
      ...base,
      skipLines: 1,
      skipFooterLines: 1,
      include: { start: 1, length: 1, equals: 'D' },
    })
    expect(r).toEqual({
      out: [
        { row: 2, type: 'D', id: '0001', name: 'Ada' },
        { row: 3, type: 'D', id: '0002', name: null },
        {
          fail: 6,
          column: 'name',
          reason: 'record too short: column needs 11 characters, the record has 7',
        },
      ],
      empty: 1,
      skipped: 3,
    })
  })
  it('flr: last record without a trailing newline', async () => {
    const r = await all('D0001Ada   \nD0002Grace ', base)
    expect(r.out).toEqual([
      { row: 1, type: 'D', id: '0001', name: 'Ada' },
      { row: 2, type: 'D', id: '0002', name: 'Grace' },
    ])
  })
  it('relaxLineLength reads a column the record is too short for as null', async () => {
    const r = await all('D0003Bo\n', { ...base, relaxLineLength: true })
    expect(r.out).toEqual([{ row: 1, type: 'D', id: '0003', name: null }])
  })
  it('recordSeparator none cuts blocks of recordLength; a short last block fails; a final line break is fine', async () => {
    const spec: FlrSpec = { ...base, recordSeparator: 'none', recordLength: 11 }
    expect((await all('D0001Ada   D0002Grace D0003', spec)).out).toEqual([
      { row: 1, type: 'D', id: '0001', name: 'Ada' },
      { row: 2, type: 'D', id: '0002', name: 'Grace' },
      { fail: 3, column: undefined, reason: 'expected a record of 11 characters, got 5' },
    ])
    expect((await all('D0001Ada   D0002Grace \n', spec)).out).toHaveLength(2)
  })
  it('positions count characters after decoding (windows-1253 Greek)', async () => {
    const body = Buffer.concat([
      Buffer.from('D0001'),
      Buffer.from([0xc1, 0xe8, 0xde, 0xed, 0xe1]),
      Buffer.from(' \n'),
    ])
    const r = await all(body, { ...base, encoding: 'windows-1253', recordLength: 11 })
    expect(r.out).toEqual([{ row: 1, type: 'D', id: '0001', name: 'Αθήνα' }])
  })
  it('more footer lines than the file has: every record is skipped, none is read', async () => {
    expect(await all('D0001Ada   \n', { ...base, skipFooterLines: 3 })).toEqual({
      out: [],
      empty: 0,
      skipped: 1,
    })
  })
})
