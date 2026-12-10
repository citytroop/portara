import { describe, expect, it } from 'vitest'

import type { FormatSpec } from '../src/plan.js'

import { groupLines, PdfTable, type TextItem } from '../src/formats/pdf-layout.js'

type PdfSpec = Extract<FormatSpec, { kind: 'pdf' }>

const item = (x: number, y: number, text: string): TextItem => ({
  x,
  y,
  text,
  width: text.length * 5,
})
const spec: PdfSpec = {
  kind: 'pdf',
  header: { required: ['Date', 'Amount'], repeats: true },
  columns: [
    { name: 'Date', from: 40, to: 95 },
    { name: 'Description', from: 95, to: 380 },
    { name: 'Amount', from: 380, to: 470 },
  ],
  rowAnchor: 'Date',
  ignoreLines: ['^Page \\d+$'],
  endBefore: '^Total',
  lineTolerance: 2,
  nullTokens: [''],
  maxBytes: 1,
}
const head = (y: number): TextItem[] => [
  item(40, y, 'Date'),
  item(100, y, 'Description'),
  item(400, y, 'Amount'),
]
const row = (y: number, d: string, t: string, a: string): TextItem[] => [
  item(40, y, d),
  item(100, y, t),
  item(440, y, a),
]

describe('groupLines', () => {
  it('groups pieces within the tolerance, orders lines top to bottom and pieces left to right, drops blank lines', () => {
    const lines = groupLines(
      [
        item(100, 11.5, 'b'),
        item(40, 10, 'a'),
        item(60, 10, ' '),
        item(40, 30, 'c'),
        item(40, 50, '  '),
      ],
      2,
    )
    expect(lines.map((l) => [l.y, l.text])).toEqual([
      [10, 'a b'],
      [30, 'c'],
    ])
  })
})

describe('PdfTable', () => {
  it('reads the rows under the header: wrapped lines join the row above, ignored lines and everything from endBefore are dropped', () => {
    const t = new PdfTable(spec)
    const r = t.page(
      groupLines(
        [
          item(40, 20, 'Statement'),
          ...head(100),
          ...row(120, '01/02', 'SHOP', '1.00'),
          item(100, 132, 'LONDON'),
          item(100, 144, 'GB'),
          ...row(160, '02/02', 'CAFE', '2.00'),
          item(200, 300, 'Page 1'),
          item(40, 180, 'Total'),
          ...row(200, '03/02', 'AFTER', '3.00'),
        ],
        2,
      ),
      1,
    )
    expect(r).toEqual({
      hasHeader: true,
      rows: [
        { page: 1, line: 3, cells: ['01/02', 'SHOP LONDON GB', '1.00'] },
        { page: 1, line: 6, cells: ['02/02', 'CAFE', '2.00'] },
      ],
    })
    expect(t.headerSeen).toBe(true)
  })
  it('header.repeats true: a page without the header gives no rows; line numbers run across pages', () => {
    const t = new PdfTable(spec)
    t.page(groupLines([...head(100), ...row(120, '01/02', 'A', '1.00')], 2), 1)
    expect(t.page(groupLines(row(120, '04/02', 'X', '4.00'), 2), 2)).toEqual({
      hasHeader: false,
      rows: [],
    })
    const third = t.page(groupLines([...head(100), ...row(120, '05/02', 'Y', '5.00')], 2), 3)
    expect(third.rows).toEqual([{ page: 3, line: 5, cells: ['05/02', 'Y', '5.00'] }])
  })
  it('header.repeats false: pages after the header are read from the top of the area', () => {
    const t = new PdfTable({ ...spec, header: { required: ['Date', 'Amount'], repeats: false } })
    expect(t.page(groupLines(row(120, '04/02', 'X', '4.00'), 2), 1).rows).toEqual([])
    t.page(groupLines(head(100), 2), 2)
    expect(t.page(groupLines(row(120, '04/02', 'X', '4.00'), 2), 3).rows).toHaveLength(1)
  })
  it('fails closed: a continuation before any row, text outside every column, undecodable text', () => {
    const t = new PdfTable(spec)
    const r = t.page(
      groupLines(
        [
          ...head(100),
          item(100, 110, 'orphan'),
          ...row(120, '01/02', 'BAD', '1.00'),
          item(500, 120, 'stray'),
          item(100, 132, 'cont'),
          ...row(150, '02/02', 'OK', '2.00'),
          item(100, 162, 'bad � cont'),
          item(100, 174, 'more'),
          ...row(190, '03/02', 'OK2', '3.00'),
        ],
        2,
      ),
      1,
    )
    // The row at line 5 is lost with its broken continuation line: a row is all of its lines.
    expect(r.rows).toEqual([
      { page: 1, line: 2, reason: 'a continuation line comes before any row' },
      { page: 1, line: 3, reason: 'text outside every column at x 500' },
      { page: 1, line: 5, reason: 'text the PDF cannot map to characters' },
      { page: 1, line: 8, cells: ['03/02', 'OK2', '3.00'] },
    ])
  })
  it('a piece that spans two columns fails its row; the rows before and after it are intact', () => {
    const t = new PdfTable(spec)
    const r = t.page(
      groupLines(
        [
          ...head(100),
          ...row(120, '01/02', 'SHOP', '1.00'),
          // Starts in Date, ends 10 points inside Description; its midpoint is in Date.
          { x: 40, y: 140, text: '02/02/2026 Bo', width: 65 },
          item(440, 140, '2.00'),
          ...row(160, '03/02', 'CAFE', '3.00'),
        ],
        2,
      ),
      1,
    )
    expect(r.rows).toEqual([
      { page: 1, line: 2, cells: ['01/02', 'SHOP', '1.00'] },
      { page: 1, line: 3, reason: 'text spans two columns at x 40' },
      { page: 1, line: 4, cells: ['03/02', 'CAFE', '3.00'] },
    ])
  })
  it('a spanning piece whose midpoint is past the anchor column fails with the row above it, never merged into it', () => {
    const t = new PdfTable(spec)
    const r = t.page(
      groupLines(
        [
          ...head(100),
          ...row(120, '01/02', 'SHOP', '1.00'),
          item(40, 140, '02/02/2026 Books and more books'),
          item(440, 140, '2.00'),
          ...row(160, '03/02', 'CAFE', '3.00'),
        ],
        2,
      ),
      1,
    )
    // The line has no anchor, so it reads as a broken continuation of the row above: both are rejected.
    expect(r.rows).toEqual([
      { page: 1, line: 2, reason: 'text spans two columns at x 40' },
      { page: 1, line: 4, cells: ['03/02', 'CAFE', '3.00'] },
    ])
  })
  it('accepts a piece that overhangs a neighbouring column by at most 1 point, or into space no column claims', () => {
    const t = new PdfTable(spec)
    const r = t.page(
      groupLines(
        [
          ...head(100),
          item(40, 120, '01/02'),
          // Ends at 380.5: half a point into Amount.
          { x: 100, y: 120, text: 'LONG', width: 280.5 },
          // Right-aligned: ends exactly at Amount's `to`.
          { x: 440, y: 120, text: '1.00', width: 30 },
          item(40, 140, '02/02'),
          // Ends past Amount's `to`, where no column is declared.
          { x: 445, y: 140, text: '2.00', width: 35 },
        ],
        2,
      ),
      1,
    )
    expect(r.rows).toEqual([
      { page: 1, line: 2, cells: ['01/02', 'LONG', '1.00'] },
      { page: 1, line: 3, cells: ['02/02', '', '2.00'] },
    ])
  })
  it('without a header and without an anchor every line inside the area is a row', () => {
    const { header: _header, rowAnchor: _anchor, ...bare } = spec
    const t = new PdfTable({ ...bare, area: { top: 100, bottom: 200 } })
    const r = t.page(
      groupLines(
        [
          item(40, 50, 'above'),
          ...row(120, 'a', 'b', 'c'),
          item(100, 132, 'd'),
          item(40, 250, 'below'),
        ],
        2,
      ),
      1,
    )
    expect(r.rows).toEqual([
      { page: 1, line: 2, cells: ['a', 'b', 'c'] },
      { page: 1, line: 3, cells: ['', 'd', ''] },
    ])
  })
})
