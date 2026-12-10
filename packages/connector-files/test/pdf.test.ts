import { buildPdf, type PdfText } from '@portara-io/testkit'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { FileRef, FormatSpec } from '../src/plan.js'

import { pdfRecords } from '../src/formats/pdf.js'
import { head, PAGE_1, PAGE_2, PAGE_3, row } from './fixtures/pdf.js'
import { dirWith } from './helpers/run.js'

type PdfSpec = Extract<FormatSpec, { kind: 'pdf' }>

const base: PdfSpec = {
  kind: 'pdf',
  header: { required: ['Date', 'Description', 'Amount'], repeats: true },
  columns: [
    { name: 'Date', from: 40, to: 95 },
    { name: 'Description', from: 95, to: 380 },
    { name: 'Amount', from: 380, to: 470 },
  ],
  rowAnchor: 'Date',
  ignoreLines: ['^Page \\d+ of \\d+$'],
  endBefore: '^Closing balance',
  lineTolerance: 2,
  nullTokens: [''],
  maxBytes: 67_108_864,
}

async function all(body: Uint8Array, spec: PdfSpec = base) {
  const d = dirWith({ 'a.pdf': body })
  const file: FileRef = {
    name: 'a.pdf',
    path: join(d, 'a.pdf'),
    size: body.length,
    mtime: '',
    hash: '',
  }
  const pages: boolean[] = []
  const out: unknown[] = []
  for await (const r of pdfRecords(file, spec, (h) => pages.push(h))) {
    out.push('values' in r ? { row: r.row, ...r.values } : { fail: r.row, reason: r.reason })
  }
  return { out, pages }
}
const one = (texts: PdfText[]): Uint8Array => buildPdf([{ texts }])

describe('pdfRecords', () => {
  it('reads a three-page statement: wrapped description, page footers ignored, closing balance cut, a page without the table', async () => {
    const r = await all(buildPdf([{ texts: PAGE_1 }, { texts: PAGE_2 }, { texts: PAGE_3 }]))
    expect(r).toEqual({
      out: [
        { row: 3, Date: '01/02/2026', Description: 'SHOP ONE LONDON GB', Amount: '12.30' },
        { row: 5, Date: '02/02/2026', Description: 'CAFE TWO', Amount: '-3.50' },
        { row: 8, Date: '03/02/2026', Description: 'SHOP THREE', Amount: '7.00' },
      ],
      pages: [true, true, false],
    })
  })
  it('row failures name the page', async () => {
    const r = await all(
      one([
        ...head(100),
        { x: 100, y: 110, text: 'orphan' },
        ...row(120, '01/02/2026', 'OK', '1.00'),
        ...row(140, '02/02/2026', 'BAD', '2.00'),
        { x: 500, y: 140, text: 'stray' },
      ]),
    )
    expect(r.out).toEqual([
      { fail: 2, reason: 'page 1: a continuation line comes before any row' },
      { row: 3, Date: '01/02/2026', Description: 'OK', Amount: '1.00' },
      { fail: 4, reason: 'page 1: text outside every column at x 500' },
    ])
  })
  it('fails closed on a file it cannot read as a horizontal text layer', async () => {
    await expect(all(one(PAGE_3))).rejects.toMatchObject({
      name: 'FileParseError',
      reason: 'no page has a line with Date, Description, Amount',
    })
    await expect(all(buildPdf([{ texts: PAGE_1, rotate: 90 }]))).rejects.toMatchObject({
      reason: 'page 1 is rotated',
    })
    await expect(all(one([]))).rejects.toMatchObject({ reason: 'page 1 has no text layer' })
    await expect(all(new Uint8Array(Buffer.from('hello')))).rejects.toMatchObject({
      name: 'FileParseError',
      reason: expect.stringMatching(/^not a readable PDF/),
    })
    await expect(all(one(PAGE_1), { ...base, maxBytes: 10 })).rejects.toMatchObject({
      reason: expect.stringContaining('over options.maxBytes'),
    })
    await expect(all(one(PAGE_1), { ...base, pages: [2] })).rejects.toMatchObject({
      reason: 'options.pages names page 2; the PDF has 1',
    })
  })
  it('options.pages reads only the pages it names', async () => {
    const r = await all(buildPdf([{ texts: PAGE_1 }, { texts: PAGE_2 }, { texts: PAGE_3 }]), {
      ...base,
      pages: [2],
    })
    expect(r.out).toEqual([
      { row: 2, Date: '03/02/2026', Description: 'SHOP THREE', Amount: '7.00' },
    ])
  })
  it('a page past the last one fails before any row is yielded', async () => {
    const d = dirWith({
      'a.pdf': buildPdf([{ texts: PAGE_1 }, { texts: PAGE_2 }, { texts: PAGE_3 }]),
    })
    const file: FileRef = { name: 'a.pdf', path: join(d, 'a.pdf'), size: 0, mtime: '', hash: '' }
    const seen: unknown[] = []
    await expect(
      (async () => {
        for await (const r of pdfRecords(file, { ...base, pages: [1, 5] }, () => undefined)) {
          seen.push(r)
        }
      })(),
    ).rejects.toMatchObject({ reason: 'options.pages names page 5; the PDF has 3' })
    expect(seen).toEqual([])
  })
  it('text with parentheses and backslashes survives', async () => {
    const r = await all(one([...head(100), ...row(120, '01/02/2026', 'A (B) \\ C', '1.00')]))
    expect(r.out).toEqual([
      { row: 2, Date: '01/02/2026', Description: 'A (B) \\ C', Amount: '1.00' },
    ])
  })
})
