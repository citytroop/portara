import type { JsonValue } from '@portara-io/core'

import { TextDecoder } from 'node:util'
import { SaxesParser } from 'saxes'
import yauzl, { type Entry, type ZipFile } from 'yauzl'

import type { FileRef, FormatSpec } from '../plan.js'
import type { Row } from './tabular.js'

import { ConfigError, FileParseError } from '../errors.js'
import { excelSerialToIso } from '../fields/date.js'

type XlsxSpec = Extract<FormatSpec, { kind: 'xlsx' }>

interface Zip {
  zip: ZipFile
  entries: Map<string, Entry>
}

function openZip(file: FileRef): Promise<Zip> {
  return new Promise((resolve, reject) => {
    yauzl.open(file.path, { lazyEntries: true, autoClose: false }, (err, zip) => {
      if (err || !zip) {
        reject(
          new FileParseError({
            file: file.name,
            row: 0,
            // The zip library's message may quote entry names; it is not passed on.
            reason: 'not an .xlsx zip (an encrypted workbook, or a binary .xls?)',
          }),
        )
        return
      }
      const entries = new Map<string, Entry>()
      zip.on('entry', (e: Entry) => {
        entries.set(e.fileName.replace(/^\//, ''), e)
        zip.readEntry()
      })
      zip.on('end', () => resolve({ zip, entries }))
      zip.on('error', () =>
        reject(new FileParseError({ file: file.name, row: 0, reason: 'not a readable .xlsx zip' })),
      )
      zip.readEntry()
    })
  })
}

function streamOf(z: Zip, entry: Entry): Promise<NodeJS.ReadableStream> {
  return new Promise((resolve, reject) => {
    z.zip.openReadStream(entry, (err, s) => {
      if (err || !s) reject(err ?? new Error('no stream'))
      else resolve(s)
    })
  })
}

async function textOf(z: Zip, entry: Entry): Promise<string> {
  const chunks: Buffer[] = []
  for await (const c of await streamOf(z, entry)) chunks.push(c as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

type Attrs = Record<string, string>
interface Handlers {
  open?: (name: string, attrs: Attrs) => void
  text?: (t: string) => void
  close?: (name: string) => void
}

/** A workbook part that is not well-formed XML. Carries the position only: saxes's message quotes the text. */
class XmlPartError extends Error {
  constructor(where: string) {
    super(`malformed XML at ${where}`)
    this.name = 'XmlPartError'
  }
}
const positionOf = (p: SaxesParser): string => `line ${p.line}, column ${p.column}`

/** A part's parse error as the file's structural failure; anything else is passed through. */
function asParseError(file: FileRef, err: unknown): unknown {
  return err instanceof XmlPartError
    ? new FileParseError({
        file: file.name,
        row: 0,
        reason: `not a valid .xlsx workbook: ${err.message}`,
      })
    : err
}

/** Runs a saxes parser over a text with the given handlers; throws the first parser error. */
function sax(text: string, handlers: Handlers): void {
  const p = new SaxesParser()
  let failure: Error | undefined
  p.on('error', () => (failure ??= new XmlPartError(positionOf(p))))
  if (handlers.open) p.on('opentag', (t) => handlers.open?.(t.name, t.attributes as Attrs))
  if (handlers.text) p.on('text', (t) => handlers.text?.(t))
  if (handlers.close) p.on('closetag', (t) => handlers.close?.(t.name))
  p.write(text).close()
  if (failure) throw failure
}

const local = (name: string): string =>
  name.includes(':') ? (name.split(':').pop() as string) : name

export interface SheetInfo {
  name: string
  rid: string
  hidden: boolean
}

interface Workbook {
  date1904: boolean
  sheets: SheetInfo[]
}

function parseWorkbook(xml: string): Workbook {
  const wb: Workbook = { date1904: false, sheets: [] }
  sax(xml, {
    open: (name, a) => {
      const n = local(name)
      if (n === 'workbookPr' && (a['date1904'] === '1' || a['date1904'] === 'true')) {
        wb.date1904 = true
      }
      if (n === 'sheet') {
        wb.sheets.push({
          name: a['name'] ?? '',
          rid: a['r:id'] ?? a['id'] ?? '',
          hidden: a['state'] === 'hidden' || a['state'] === 'veryHidden',
        })
      }
    },
  })
  return wb
}

function parseRels(xml: string): Map<string, string> {
  const out = new Map<string, string>()
  sax(xml, {
    open: (name, a) => {
      if (local(name) === 'Relationship' && a['Id'] !== undefined && a['Target'] !== undefined) {
        out.set(a['Id'], a['Target'])
      }
    },
  })
  return out
}

function parseSharedStrings(xml: string): string[] {
  const out: string[] = []
  let cur: string | undefined
  let depthT = 0
  let inPhonetic = 0
  sax(xml, {
    open: (name) => {
      const n = local(name)
      if (n === 'si') cur = ''
      else if (n === 'rPh') inPhonetic++
      else if (n === 't' && cur !== undefined && inPhonetic === 0) depthT++
    },
    text: (t) => {
      if (depthT > 0 && cur !== undefined) cur += t
    },
    close: (name) => {
      const n = local(name)
      if (n === 't' && depthT > 0) depthT--
      else if (n === 'rPh') inPhonetic--
      else if (n === 'si' && cur !== undefined) {
        out.push(cur)
        cur = undefined
      }
    },
  })
  return out
}

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47])

/** Which cell style indexes render as dates: builtin date ids, or custom codes with day/month/year/hour tokens. */
function parseDateStyles(xml: string): Set<number> {
  const custom = new Map<number, string>()
  const xfs: number[] = []
  let inCellXfs = false
  sax(xml, {
    open: (name, a) => {
      const n = local(name)
      if (n === 'numFmt' && a['numFmtId'] !== undefined) {
        custom.set(Number(a['numFmtId']), a['formatCode'] ?? '')
      } else if (n === 'cellXfs') inCellXfs = true
      else if (n === 'xf' && inCellXfs) xfs.push(Number(a['numFmtId'] ?? '0'))
    },
    close: (name) => {
      if (local(name) === 'cellXfs') inCellXfs = false
    },
  })
  const isDateCode = (code: string): boolean =>
    /[ymdhs]/i.test(
      code
        .replace(/"[^"]*"/g, '')
        .replace(/\[[^\]]*\]/g, '')
        .replace(/General/gi, ''),
    )
  const out = new Set<number>()
  xfs.forEach((id, i) => {
    const code = custom.get(id)
    if (BUILTIN_DATE_FORMATS.has(id) || (code !== undefined && isDateCode(code))) out.add(i)
  })
  return out
}

function columnIndex(ref: string): number {
  let n = 0
  for (const ch of ref) {
    if (ch < 'A' || ch > 'Z') break
    n = n * 26 + (ch.charCodeAt(0) - 64)
  }
  return n - 1
}

/** Workbook sheets in order, for the detection pass. */
export async function listSheets(file: FileRef): Promise<SheetInfo[]> {
  const z = await openZip(file)
  try {
    const wb = z.entries.get('xl/workbook.xml')
    if (!wb) {
      throw new FileParseError({
        file: file.name,
        row: 0,
        reason: 'not an .xlsx workbook: missing xl/workbook.xml',
      })
    }
    return parseWorkbook(await textOf(z, wb)).sheets
  } catch (err) {
    throw asParseError(file, err)
  } finally {
    z.zip.close()
  }
}

interface CellState {
  col: number
  ref: string
  t: string | undefined
  s: number
  v: string
  hasV: boolean
  hasF: boolean
  is: string
  inV: boolean
  inIs: boolean
}

/** Physical rows of one sheet. Cells beyond the last non-empty one are dropped; a row of only empty cells is `[]`. */
export async function* xlsxRows(file: FileRef, spec: XlsxSpec): AsyncIterable<Row> {
  const z = await openZip(file)
  try {
    const need = (name: string): Entry => {
      const e = z.entries.get(name)
      if (!e) {
        throw new FileParseError({
          file: file.name,
          row: 0,
          reason: `not an .xlsx workbook: missing ${name}`,
        })
      }
      return e
    }
    const wb = parseWorkbook(await textOf(z, need('xl/workbook.xml')))
    const rels = parseRels(await textOf(z, need('xl/_rels/workbook.xml.rels')))
    const sheet =
      typeof spec.sheet === 'number'
        ? wb.sheets[spec.sheet - 1]
        : wb.sheets.find((s) => s.name === spec.sheet)
    if (!sheet) {
      throw new ConfigError(
        `options.sheet: no sheet ${JSON.stringify(spec.sheet)} (sheets: ${wb.sheets.map((s) => s.name).join(', ')})`,
      )
    }
    const target = rels.get(sheet.rid) ?? ''
    if (target.endsWith('.bin')) {
      throw new FileParseError({
        file: file.name,
        row: 0,
        reason: 'binary .xlsb workbooks are not supported',
      })
    }
    const sheetEntry = need(target.startsWith('/') ? target.slice(1) : `xl/${target}`)
    const sstEntry = z.entries.get('xl/sharedStrings.xml')
    if (sstEntry && sstEntry.uncompressedSize > spec.maxSharedStringsBytes) {
      throw new FileParseError({
        file: file.name,
        row: 0,
        reason: `shared strings table is ${sstEntry.uncompressedSize} bytes, over options.maxSharedStringsBytes ${spec.maxSharedStringsBytes}`,
      })
    }
    const shared = sstEntry ? parseSharedStrings(await textOf(z, sstEntry)) : []
    const stylesEntry = z.entries.get('xl/styles.xml')
    const dateStyles = stylesEntry
      ? parseDateStyles(await textOf(z, stylesEntry))
      : new Set<number>()

    const parser = new SaxesParser()
    const ready: Row[] = []
    let failure: Error | undefined
    let rowNum = 0
    let rowCounter = 0
    let cells: JsonValue[] = []
    let cell: CellState | undefined
    const fail = (col: string, reason: string): never => {
      throw new FileParseError({ file: file.name, row: rowNum, column: col, reason })
    }
    const valueOf = (c: CellState): JsonValue => {
      if (c.t === 's') {
        if (!c.hasV) return null
        const s = shared[Number(c.v)]
        return s === undefined ? fail(c.ref, `shared string ${c.v} not found`) : s
      }
      if (c.t === 'inlineStr') return c.is
      if (c.t === 'str') return c.hasV ? c.v : ''
      if (c.t === 'b') return c.v === '1'
      if (c.t === 'e') return fail(c.ref, `error cell ${c.v}`)
      if (!c.hasV) return c.hasF ? fail(c.ref, 'formula without a stored result') : null
      const num = Number(c.v)
      if (!Number.isFinite(num)) return fail(c.ref, 'not a number')
      return dateStyles.has(c.s) ? excelSerialToIso(num, wb.date1904) : num
    }
    parser.on(
      'error',
      () =>
        (failure ??= new FileParseError({
          file: file.name,
          row: rowNum,
          reason: `malformed sheet XML at ${positionOf(parser)}`,
        })),
    )
    parser.on('opentag', (tag) => {
      const n = local(tag.name)
      const a = tag.attributes as Attrs
      if (n === 'row') {
        rowCounter++
        rowNum = a['r'] !== undefined ? Number(a['r']) : rowCounter
        cells = []
      } else if (n === 'c') {
        const ref = a['r'] ?? ''
        const col = ref === '' ? cells.length : columnIndex(ref)
        cell = {
          col,
          ref: ref.replace(/\d+$/, '') || String(col + 1),
          t: a['t'],
          s: Number(a['s'] ?? '0'),
          v: '',
          hasV: false,
          hasF: false,
          is: '',
          inV: false,
          inIs: false,
        }
      } else if (cell && n === 'v') {
        cell.inV = true
        cell.hasV = true
      } else if (cell && n === 'f') cell.hasF = true
      else if (cell && n === 't' && cell.t === 'inlineStr') cell.inIs = true
    })
    parser.on('text', (t) => {
      if (!cell) return
      if (cell.inV) cell.v += t
      else if (cell.inIs) cell.is += t
    })
    parser.on('closetag', (tag) => {
      const n = local(tag.name)
      if (cell && n === 'v') cell.inV = false
      else if (cell && n === 't') cell.inIs = false
      else if (cell && n === 'c') {
        const c = cell
        cell = undefined
        let value: JsonValue
        try {
          value = valueOf(c)
        } catch (e) {
          failure ??= e as Error
          return
        }
        while (cells.length < c.col) cells.push(null)
        cells[c.col] = value
      } else if (n === 'row') {
        let end = cells.length
        while (end > 0 && cells[end - 1] === null) end--
        ready.push({ row: rowNum, cells: cells.slice(0, end) })
      }
    })
    const decoder = new TextDecoder('utf-8')
    for await (const chunk of await streamOf(z, sheetEntry)) {
      parser.write(decoder.decode(chunk as Buffer, { stream: true }))
      if (failure) throw failure
      while (ready.length > 0) yield ready.shift() as Row
    }
    parser.write(decoder.decode()).close()
    if (failure) throw failure
    while (ready.length > 0) yield ready.shift() as Row
  } catch (err) {
    throw asParseError(file, err)
  } finally {
    z.zip.close()
  }
}
