import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import { describe, expect, it } from 'vitest'

import type { FileRef, FormatSpec } from '../src/plan.js'

import { proposeXml } from '../src/detect/xml.js'
import { csvRows } from '../src/formats/csv.js'
import { jsonRecords } from '../src/formats/json.js'
import { listSheets, xlsxRows } from '../src/formats/xlsx.js'
import { xmlRecords } from '../src/formats/xml.js'
import { dirWith } from './helpers/run.js'

/**
 * A reader's error reaches `draft --json`, `introspect --json` and `extract`:
 * a reason built from a parser's message must never carry the input's text.
 */
const SENTINEL = 'ZQX-SENTINEL'

function fileOf(name: string, body: string | Uint8Array): FileRef {
  const d = dirWith({ [name]: body })
  return { name, path: join(d, name), size: 0, mtime: '', hash: '' }
}

async function failure(it: AsyncIterable<unknown> | Promise<unknown>): Promise<unknown> {
  try {
    if (Symbol.asyncIterator in it) for await (const x of it) void x
    else await it
  } catch (err) {
    return err
  }
  throw new Error('expected a failure')
}

/** Every failure, whether thrown or yielded as a reject: none may quote the sentinel. */
async function outcomes(it: AsyncIterable<unknown>): Promise<string> {
  const out: unknown[] = []
  try {
    for await (const x of it) out.push(x)
  } catch (err) {
    const e = err as Error & { reason?: string }
    out.push({ name: e.name, message: e.message, reason: e.reason })
  }
  return JSON.stringify(out)
}

function expectClean(err: unknown): void {
  const e = err as Error & { reason?: string }
  expect(e.name).toBe('FileParseError')
  expect(e.message).not.toContain('ZQX')
  expect(e.reason ?? '').not.toContain('ZQX')
}

/** A stored (uncompressed) zip, so a test can put malformed XML inside a workbook. */
function storedZip(files: Record<string, string>): Uint8Array {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, 'utf8')
    const fname = Buffer.from(name, 'utf8')
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(fname.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(fname.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, fname, data)
    centrals.push(central, fname)
    offset += local.length + fname.length + data.length
  }
  const cd = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  const n = Object.keys(files).length
  end.writeUInt16LE(n, 8)
  end.writeUInt16LE(n, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(offset, 16)
  return new Uint8Array(Buffer.concat([...locals, cd, end]))
}

const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const workbook = (extra = ''): Record<string, string> => ({
  'xl/workbook.xml': `<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets>${extra}</workbook>`,
  'xl/_rels/workbook.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
})
const sheet = (rows: string): string =>
  `<worksheet xmlns="${NS}"><sheetData>${rows}</sheetData></worksheet>`

describe('reader errors carry no input text', () => {
  it('csv: an opening quote inside a field names the code and the position only', async () => {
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
    const err = await failure(
      csvRows(fileOf('s.csv', `Id,Name,Amount\n1,a,10\n2,${SENTINEL}"x,20\n`), spec),
    )
    expectClean(err)
    expect((err as { reason: string }).reason).toBe('INVALID_OPENING_QUOTE (line 3, column 2)')
  })

  it('xlsx: a malformed sheet, a malformed workbook, a non-numeric value and a broken zip', async () => {
    const spec: Extract<FormatSpec, { kind: 'xlsx' }> = {
      kind: 'xlsx',
      sheet: 1,
      maxSharedStringsBytes: 67_108_864,
      headerRow: 1,
      nullTokens: [''],
    }
    const malformedSheet = fileOf(
      'a.xlsx',
      storedZip({
        ...workbook(),
        'xl/worksheets/sheet1.xml': sheet(`<row r="1"><${SENTINEL}></row>`),
      }),
    )
    const e1 = await failure(xlsxRows(malformedSheet, spec))
    expectClean(e1)
    expect((e1 as { reason: string }).reason).toMatch(
      /^malformed sheet XML at line \d+, column \d+$/,
    )

    const malformedBook = fileOf(
      'b.xlsx',
      storedZip({
        ...workbook(`<${SENTINEL}>`),
        'xl/worksheets/sheet1.xml': sheet(''),
      }),
    )
    expectClean(await failure(listSheets(malformedBook)))
    expectClean(await failure(xlsxRows(malformedBook, spec)))

    const notNumber = fileOf(
      'c.xlsx',
      storedZip({
        ...workbook(),
        'xl/worksheets/sheet1.xml': sheet(`<row r="1"><c r="A1"><v>${SENTINEL}</v></c></row>`),
      }),
    )
    const e3 = await failure(xlsxRows(notNumber, spec))
    expectClean(e3)
    expect((e3 as { reason: string }).reason).toBe('not a number')

    expectClean(await failure(xlsxRows(fileOf('d.xlsx', `PK\u0003\u0004${SENTINEL}`), spec)))
  })

  it('json: a malformed document in array mode names the record position', async () => {
    const spec: Extract<FormatSpec, { kind: 'json' }> = {
      kind: 'json',
      encoding: 'utf-8',
      lines: false,
    }
    const text = await outcomes(jsonRecords(fileOf('a.json', `[{"a":1},{"a":${SENTINEL}}]`), spec))
    expect(text).toContain('FileParseError')
    expect(text).not.toContain('ZQX')
  })

  it('xml: a malformed document, read and detected, names the position only', async () => {
    const body = `<Orders><Order><Id>1</Id></Order><Order><${SENTINEL}></Order></Orders>`
    const spec: Extract<FormatSpec, { kind: 'xml' }> = {
      kind: 'xml',
      records: 'Orders/Order',
      arrays: [],
      nullTokens: [''],
      maxRecordBytes: 1_048_576,
    }
    const read = await outcomes(xmlRecords(fileOf('a.xml', body), spec))
    expect(read).toContain('malformed XML at line')
    expect(read).not.toContain('ZQX')
    const detected = await failure(proposeXml(fileOf('b.xml', body)))
    expectClean(detected)
  })
})
