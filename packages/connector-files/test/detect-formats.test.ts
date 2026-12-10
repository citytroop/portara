import { buildPdf, type PdfText } from '@portara-io/testkit'
import { describe, expect, it } from 'vitest'

import { detectFileConfig } from '../src/detect/detect.js'
import { looksFixedLength, proposeFlr, readsAsFixedLength } from '../src/detect/flr.js'
import { proposePdf } from '../src/detect/pdf.js'
import { pdfProfile } from '../src/engine.js'
import { groupLines, type PdfLine } from '../src/formats/pdf-layout.js'
import { dirWith, readAll } from './helpers/run.js'

const FLR = ['0001 Ada      000012345', '0002 Grace    000000500', '0003 Bo       000000001']
const ORDERS = `<Orders>
<Order id="1"><Date>2026-02-01</Date><Total>12.50</Total><Lines><Line><Sku>SECRETSKU</Sku></Line><Line><Sku>B</Sku></Line><Line><Sku>C</Sku></Line></Lines></Order>
<Order id="2"><Date>2026-02-02</Date><Total>3.00</Total><Lines><Line><Sku>D</Sku></Line></Lines></Order>
</Orders>`

describe('fixed-length detection', () => {
  it('recognises equal-length lines that no delimiter splits evenly', () => {
    expect(looksFixedLength(FLR)).toBe(true)
    expect(looksFixedLength(['abc', 'de'])).toBe(false)
    expect(looksFixedLength(['only one line'])).toBe(false)
  })
  it('detect: equal-length csv stays csv', () => {
    expect(looksFixedLength(['a,b,c', 'd,e,f'])).toBe(false)
    expect(looksFixedLength(['id;name', '01;Adam', '02;Bert'])).toBe(false)
  })
  it('cuts columns where every sampled line is blank', () => {
    expect(proposeFlr(FLR).options).toEqual({
      recordLength: 23,
      columns: [
        { name: 'c1', start: 1, length: 4 },
        { name: 'c2', start: 6, length: 5 },
        { name: 'c3', start: 15, length: 9 },
      ],
    })
  })
  it('asks about lines of another length instead of guessing which to skip', () => {
    const p = proposeFlr(['HDR', ...FLR, 'TRL 3'])
    expect(p.options['recordLength']).toBe(23)
    expect(p.questions.map((q) => q.property)).toEqual(['/options/columns', '/options/skipLines'])
  })
  it('detectFileConfig proposes a block that names no value from the file', async () => {
    const d = dirWith({ 'p.txt': FLR.join('\n') + '\n' })
    const r = await detectFileConfig('p.txt', { deps: { cwd: () => d } })
    expect(r.type).toBe('flr')
    expect(r.config).toMatchObject({
      type: 'flr',
      path: 'p.txt',
      options: { recordLength: 23, columns: [{ name: 'c1' }, { name: 'c2' }, { name: 'c3' }] },
    })
    expect(r.questions.some((q) => q.property === '/options/columns')).toBe(true)
    const printed = JSON.stringify(r)
    for (const value of ['Ada', 'Grace', '000012345']) expect(printed).not.toContain(value)
  })
  it('a .txt that is csv is still detected as csv', async () => {
    const d = dirWith({ 'c.txt': 'id,name\n1,Ada\n2,Bob\n' })
    expect((await detectFileConfig('c.txt', { deps: { cwd: () => d } })).type).toBe('csv')
  })
})

describe('xml detection', () => {
  it('proposes the records path, the arrays and typed fields, and names no value', async () => {
    const d = dirWith({ 'o.xml': ORDERS })
    const r = await detectFileConfig('o.xml', { deps: { cwd: () => d } })
    expect(r.type).toBe('xml')
    expect(r.config).toMatchObject({
      type: 'xml',
      path: 'o.xml',
      options: { records: 'Orders/Order', arrays: ['Lines/Line'] },
      fields: { Date: { type: 'date', pattern: 'yyyy-MM-dd' }, Total: { type: 'decimal' } },
    })
    expect(r.findings).toContainEqual({
      property: '/options/records',
      value: 'Orders/Order',
      confidence: 1,
    })
    expect(JSON.stringify(r)).not.toContain('SECRETSKU')
  })
  it('lists other repeated elements as alternatives', async () => {
    const d = dirWith({
      'o.xml': '<Doc><Sum><S>1</S><S>2</S></Sum><Rows><Row/><Row/><Row/></Rows></Doc>',
    })
    const r = await detectFileConfig('o.xml', { deps: { cwd: () => d } })
    expect(r.findings).toContainEqual({
      property: '/options/records',
      value: 'Doc/Rows/Row',
      confidence: 0.7,
      alternatives: ['Doc/Sum/S'],
    })
  })
  it('asks when no element repeats', async () => {
    const d = dirWith({ 'o.xml': '<Doc><Head><A>1</A></Head></Doc>' })
    const r = await detectFileConfig('o.xml', { deps: { cwd: () => d } })
    expect(r.questions.map((q) => q.property)).toContain('/options/records')
  })
})

describe('type sniffing keeps ordinary text as csv', () => {
  const typeOfFile = async (name: string, text: string, type?: 'flr'): Promise<string> => {
    const d = dirWith({ [name]: text })
    return (await detectFileConfig(name, { ...(type ? { type } : {}), deps: { cwd: () => d } }))
      .type
  }
  it('a one-column .csv of equal-length values is csv', async () => {
    expect(await typeOfFile('one.csv', 'code\nAB12\nCD34\n')).toBe('csv')
  })
  it('a .csv with two consistent delimiters is csv', async () => {
    expect(await typeOfFile('amb.csv', 'a,b;c\nd,e;f\ng,h;i\n')).toBe('csv')
  })
  it('a .csv starting with < is csv', async () => {
    expect(await typeOfFile('tags.csv', '<b>x</b>,1\n<b>y</b>,2\n')).toBe('csv')
  })
  it('a .txt of equal-length lines with no blank-separated columns is csv', async () => {
    expect(await typeOfFile('one.txt', 'AB12\nCD34\nEF56\n')).toBe('csv')
  })
  it('a .txt that is xml is xml', async () => {
    expect(
      await typeOfFile('doc.txt', '<Rows><Row><Id>1</Id></Row><Row><Id>2</Id></Row></Rows>'),
    ).toBe('xml')
  })
  it('--type still forces flr', async () => {
    expect(await typeOfFile('one.txt', 'AB12\nCD34\nEF56\n', 'flr')).toBe('flr')
  })
  it('readsAsFixedLength needs equal lengths and at least two columns', () => {
    expect(readsAsFixedLength(FLR)).toBe(true)
    expect(readsAsFixedLength(['AB12', 'CD34', 'EF56'])).toBe(false)
    expect(readsAsFixedLength(['abc', 'de'])).toBe(false)
  })
})

const pdfHead = (y: number): PdfText[] => [
  { x: 40, y, text: 'Date' },
  { x: 100, y, text: 'Description' },
  { x: 436, y, text: 'Amount' },
]
const pdfRow = (y: number, date: string, desc: string, amount: string): PdfText[] => [
  { x: 40, y, text: date },
  { x: 100, y, text: desc },
  { x: 470 - 5.56 * amount.length, y, text: amount },
]
const STATEMENT: PdfText[] = [
  { x: 40, y: 50, text: 'ACME BANK statement' },
  { x: 40, y: 64, text: 'Account 12345' },
  ...pdfHead(100),
  ...pdfRow(120, '01/02/2026', 'SECRETSHOP WITH A LONG NAME', '1,234,512.30'),
  { x: 100, y: 132, text: 'LONDON GB' },
  ...pdfRow(150, '02/02/2026', 'CAFE TWO', '-3.50'),
  { x: 40, y: 170, text: 'Closing balance' },
  { x: 440, y: 170, text: '15.80' },
  { x: 250, y: 800, text: 'Page 1 of 1' },
]

describe('pdf detection', () => {
  it('proposes the header, column edges between the columns’ text, and the anchor; names no value', async () => {
    const d = dirWith({ 's.pdf': buildPdf([{ texts: STATEMENT }]) })
    const r = await detectFileConfig('s.pdf', { deps: { cwd: () => d } })
    expect(r.type).toBe('pdf')
    const options = (r.config as { options: Record<string, unknown> }).options
    expect(options['header']).toEqual({ required: ['Date', 'Description', 'Amount'] })
    expect(options['rowAnchor']).toBe('Date')
    const columns = options['columns'] as { name: string; from: number; to: number }[]
    expect(columns.map((c) => c.name)).toEqual(['Date', 'Description', 'Amount'])
    // The first cut lies after the dates (which end near x 90) and before the descriptions (x 100).
    expect(columns[0]!.to).toBeGreaterThan(90)
    expect(columns[0]!.to).toBeLessThanOrEqual(100)
    // The second lies after the longest description and before the widest amount.
    expect(columns[1]!.to).toBeGreaterThan(240)
    expect(columns[1]!.to).toBeLessThan(404)
    expect(columns[1]!.from).toBe(columns[0]!.to)
    expect(columns[2]!.from).toBe(columns[1]!.to)
    expect(r.questions.map((q) => q.property)).toEqual(
      expect.arrayContaining(['/options/ignoreLines', '/options/endBefore']),
    )
    const printed = JSON.stringify(r)
    for (const value of [
      'ACME',
      'Account',
      '12345',
      'SECRETSHOP',
      'LONDON',
      'CAFE',
      '1,234,512.30',
      '-3.50',
      '01/02/2026',
      '02/02/2026',
      'Closing',
      '15.80',
      'Page',
    ]) {
      expect(printed).not.toContain(value)
    }
  })
  it('the proposed block extracts the table once the questions are answered', async () => {
    const d = dirWith({ 's.pdf': buildPdf([{ texts: STATEMENT }]) })
    const r = await detectFileConfig('s.pdf', { deps: { cwd: () => d } })
    // Only the layout is under test here: proposed field types and key are left out.
    const {
      type: _type,
      fields: _fields,
      key: _key,
      ...config
    } = r.config as {
      type: string
      fields?: unknown
      key?: unknown
      options: object
    }
    const { rows } = await readAll(pdfProfile(), d, {
      ...config,
      path: 's.pdf',
      options: {
        ...config.options,
        ignoreLines: ['^Page \\d+ of \\d+$'],
        endBefore: '^Closing balance',
      },
    } as never)
    expect(rows.map((x) => x.payload['Description'])).toEqual([
      'SECRETSHOP WITH A LONG NAME LONDON GB',
      'CAFE TWO',
    ])
  })
  it('asks for the column edges when no header line is found', () => {
    const p = proposePdf([groupLines([{ text: 'just a line', x: 10, y: 10, width: 50 }], 2)])
    expect(p.options).toBeUndefined()
    expect(p.questions.map((q) => q.property)).toEqual(['/options/columns'])
  })
  it('never takes a wider data row with letter-bearing dates as the header', async () => {
    const row = (y: number): PdfText[] => [
      { x: 40, y, text: '01 Feb' },
      { x: 100, y, text: 'SECRETSHOP' },
      { x: 250, y, text: 'SECRETTOWN' },
      { x: 440, y, text: '12.30 CR' },
    ]
    const d = dirWith({
      's.pdf': buildPdf([{ texts: [...pdfHead(100), ...row(120), ...row(140), ...row(160)] }]),
    })
    const r = await detectFileConfig('s.pdf', { deps: { cwd: () => d } })
    const options = (r.config as { options: Record<string, unknown> }).options
    expect(options['header']).toEqual({ required: ['Date', 'Description', 'Amount'] })
    const columns = options['columns'] as { name: string }[]
    expect(columns.map((c) => c.name)).toEqual(['Date', 'Description', 'Amount'])
    const printed = JSON.stringify(r)
    for (const value of ['SECRETSHOP', 'SECRETTOWN', '01 Feb', '12.30']) {
      expect(printed).not.toContain(value)
    }
  })
  it('finds no header when every multi-cell line contains a digit', () => {
    const line = (y: number, a: string, b: string): PdfLine => ({
      ...groupLines(
        [
          { text: a, x: 40, y, width: 50 },
          { text: b, x: 300, y, width: 50 },
        ],
        2,
      )[0]!,
    })
    const p = proposePdf([[line(100, 'Q1 2024', 'Total 2024'), line(120, '11 22', '33 44')]])
    expect(p.options).toBeUndefined()
    expect(p.questions.map((q) => q.property)).toEqual(['/options/columns'])
    const printed = JSON.stringify(p)
    for (const value of ['Q1', 'Total', '2024', '11 22', '33 44']) {
      expect(printed).not.toContain(value)
    }
  })
})
