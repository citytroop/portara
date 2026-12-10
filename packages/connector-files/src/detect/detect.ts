import type { DetectedType, Detection, JsonObject, JsonValue } from '@portara-io/core'

import { open, readFile } from 'node:fs/promises'
import { TextDecoder } from 'node:util'

import type { FileDeps } from '../files/resolve.js'
import type { PdfLine } from '../formats/pdf-layout.js'
import type { Row } from '../formats/tabular.js'
import type { FileRef, FormatSpec, RawRecord } from '../plan.js'

import { ConfigError } from '../errors.js'
import { defaultFileDeps, resolveFiles } from '../files/resolve.js'
import { csvRows } from '../formats/csv.js'
import { flrRecords } from '../formats/flr.js'
import { jsonRecords } from '../formats/json.js'
import { groupLines } from '../formats/pdf-layout.js'
import { pdfPages, pdfRecords } from '../formats/pdf.js'
import { tabularRecords } from '../formats/tabular.js'
import { listSheets, xlsxRows } from '../formats/xlsx.js'
import { xmlRecords } from '../formats/xml.js'
import { detectDelimiter, detectEncoding } from './csv.js'
import { proposeFlr, readsAsFixedLength } from './flr.js'
import { proposePdf } from './pdf.js'
import {
  type Finding,
  locateHeader,
  type Proposal,
  proposeFields,
  type Question,
} from './tabular.js'
import { proposeXml } from './xml.js'

export type { DetectedType, Detection }

export interface DetectOptions {
  type?: DetectedType
  /** Default 200. */
  sampleRows?: number
  deps?: Partial<FileDeps>
}

export type { Finding, Question } from './tabular.js'

const HEAD_BYTES = 65_536

async function head(path: string, bytes = HEAD_BYTES): Promise<Buffer> {
  const fh = await open(path, 'r')
  try {
    const buf = Buffer.alloc(bytes)
    const { bytesRead } = await fh.read(buf, 0, bytes, 0)
    return buf.subarray(0, bytesRead)
  } finally {
    await fh.close()
  }
}

const TEXT_EXT = /\.(csv|tsv|txt)$/i
const CSV_EXT = /\.(csv|tsv)$/i

/** The sampled head as lines, decoded with the detected encoding; a line cut by the sample is dropped. */
function headLines(h: Buffer): string[] {
  const encoding = detectEncoding(h).value as string
  const lines = new TextDecoder(encoding)
    .decode(h)
    .replace(/^\ufeff/, '')
    .split(/\r?\n/)
  return h.length >= HEAD_BYTES ? lines.slice(0, -1) : lines
}

function typeOf(path: string, h: Buffer, forced: DetectedType | undefined): DetectedType {
  if (forced) return forced
  if (h.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf'
  if (h.length >= 4 && h[0] === 0x50 && h[1] === 0x4b && h[2] === 0x03 && h[3] === 0x04) {
    return 'xlsx'
  }
  const text = h
    .toString('utf8')
    .replace(/^\ufeff/, '')
    .trimStart()
  if (text.startsWith('[') || text.startsWith('{')) return 'json'
  if (CSV_EXT.test(path)) return 'csv'
  if (text.startsWith('<')) return 'xml'
  const sample = h.subarray(0, 512)
  const printable = [...sample].filter((b) => b === 9 || b === 10 || b === 13 || b >= 32).length
  if (TEXT_EXT.test(path) || (sample.length > 0 && printable / sample.length > 0.9)) {
    return readsAsFixedLength(headLines(h)) ? 'flr' : 'csv'
  }
  throw new ConfigError(
    `cannot tell what kind of file ${path} is; pass --type csv|xlsx|json|flr|xml|pdf`,
  )
}

async function take<T>(it: AsyncIterable<T>, n: number): Promise<T[]> {
  const out: T[] = []
  for await (const x of it) {
    out.push(x)
    if (out.length >= n) break
  }
  return out
}

/** Only the scalar fields of sampled records: lists and nested objects have no type to propose. */
const scalarsOnly = (recs: JsonObject[]): JsonObject[] =>
  recs.map(
    (r) =>
      Object.fromEntries(
        Object.entries(r).filter(([, v]) => v === null || typeof v !== 'object'),
      ) as JsonObject,
  )
const columnsOf = (recs: JsonObject[]): string[] => [
  ...new Set(recs.flatMap((r) => Object.keys(r))),
]
const noop = (): void => undefined

async function* replay(rows: Row[]): AsyncIterable<Row> {
  for (const r of rows) yield r
}

async function sampleRecords(
  rows: Row[],
  headerRow: number,
  file: FileRef,
  n: number,
): Promise<JsonObject[]> {
  const spec = { headerRow, nullTokens: [''] }
  const recs = await take(tabularRecords(replay(rows), spec, undefined, file, noop), n)
  return recs.filter((r): r is RawRecord => 'values' in r).map((r) => r.values)
}

function apply(config: JsonObject, p: Proposal, findings: Finding[], questions: Question[]): void {
  config['fields'] = p.fields as unknown as JsonValue
  if (p.keyFields) config['key'] = { fields: p.keyFields }
  findings.push(...p.findings)
  questions.push(...p.questions)
}

/** For a root object: the dotted path of its only array-valued property, else undefined. Reads the whole file: it is a sample, not an extract. */
async function arrayPath(file: FileRef): Promise<string | undefined> {
  let doc: JsonValue
  try {
    doc = JSON.parse(await readFile(file.path, 'utf8')) as JsonValue
  } catch {
    // V8's message quotes the input; detection output never carries a value.
    throw new Error(
      `${file.name}: not one JSON document, and its first lines are not one JSON object each`,
    )
  }
  const walk = (v: JsonValue, prefix: string): string[] => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return []
    return Object.entries(v).flatMap(([k, x]) =>
      Array.isArray(x) ? [prefix + k] : walk(x, `${prefix}${k}.`),
    )
  }
  const paths = walk(doc, '')
  return paths.length === 1 ? paths[0] : undefined
}

/**
 * Examines one file and proposes the `source:` block for it, with what it is
 * sure of (`findings`) and what it needs to be told (`questions`). Nothing in
 * the result carries a sample value.
 */
export async function detectFileConfig(path: string, opts: DetectOptions = {}): Promise<Detection> {
  const deps: FileDeps = { ...defaultFileDeps(), ...opts.deps }
  const [file] = await resolveFiles(path, deps)
  const f = file as FileRef
  const sampleRows = opts.sampleRows ?? 200
  const h = await head(f.path)
  const type = typeOf(path, h, opts.type)
  const findings: Finding[] = []
  const questions: Question[] = []
  let columns: string[] = []
  const config: JsonObject = { type, path }

  if (type === 'csv') {
    const enc = detectEncoding(h)
    findings.push(enc)
    const encoding = enc.value as string
    const text = new TextDecoder(encoding).decode(h).replace(/^\ufeff/, '')
    const delim = detectDelimiter(text.split(/\r?\n/))
    findings.push(delim)
    const spec: Extract<FormatSpec, { kind: 'csv' }> = {
      kind: 'csv',
      encoding,
      delimiter: delim.value as string,
      quote: '"',
      escape: '"',
      headerRow: 1,
      nullTokens: [''],
      relaxColumnCount: true,
    }
    const rows = await take(csvRows(f, spec), sampleRows + 20)
    const located = locateHeader(rows)
    const headerRow = located.row
    findings.push({
      property: '/options/headerRow',
      value: headerRow,
      confidence: located.confidence,
    })
    const options: JsonObject = { delimiter: delim.value }
    if (encoding !== 'utf-8') options['encoding'] = encoding
    options['headerRow'] = headerRow
    config['options'] = options
    const recs = await sampleRecords(rows, headerRow, f, sampleRows)
    columns = columnsOf(recs)
    apply(config, proposeFields(recs, false), findings, questions)
  } else if (type === 'xlsx') {
    const spec: Extract<FormatSpec, { kind: 'xlsx' }> = {
      kind: 'xlsx',
      sheet: 1,
      maxSharedStringsBytes: 67_108_864,
      headerRow: 1,
      nullTokens: [''],
    }
    const sheets = await listSheets(f)
    const sheetName = (sheets.find((s) => !s.hidden) ?? sheets[0])?.name ?? 'Sheet1'
    const rows = await take(xlsxRows(f, { ...spec, sheet: sheetName }), sampleRows + 20)
    const located = locateHeader(rows)
    const headerRow = located.row
    config['options'] = { sheet: sheetName, headerRow }
    findings.push(
      { property: '/options/sheet', value: sheetName, confidence: 1 },
      { property: '/options/headerRow', value: headerRow, confidence: located.confidence },
    )
    const recs = await sampleRecords(rows, headerRow, f, sampleRows)
    columns = columnsOf(recs)
    apply(config, proposeFields(recs, true), findings, questions)
  } else if (type === 'flr') {
    const enc = detectEncoding(h)
    findings.push(enc)
    const encoding = enc.value as string
    const p = proposeFlr(headLines(h).slice(0, sampleRows))
    config['options'] = { ...(encoding === 'utf-8' ? {} : { encoding }), ...p.options }
    findings.push(...p.findings)
    questions.push(...p.questions)
    const spec: Extract<FormatSpec, { kind: 'flr' }> = {
      kind: 'flr',
      encoding,
      recordSeparator: 'newline',
      recordLength: p.options['recordLength'] as number,
      skipLines: 0,
      skipFooterLines: 0,
      columns: p.options['columns'] as { name: string; start: number; length: number }[],
      relaxLineLength: false,
      nullTokens: [''],
    }
    const recs = (await take(flrRecords(f, spec, noop, noop), sampleRows))
      .filter((r): r is RawRecord => 'values' in r)
      .map((r) => r.values)
    columns = spec.columns.map((c) => c.name)
    apply(config, proposeFields(recs, false), findings, questions)
  } else if (type === 'xml') {
    const p = await proposeXml(f)
    findings.push(...p.findings)
    questions.push(...p.questions)
    config['options'] = p.options ?? {}
    let recs: JsonObject[] = []
    if (p.options !== undefined) {
      const spec: Extract<FormatSpec, { kind: 'xml' }> = {
        kind: 'xml',
        records: p.options['records'] as string,
        arrays: (p.options['arrays'] as string[] | undefined) ?? [],
        nullTokens: [''],
        maxRecordBytes: 16_777_216,
      }
      const sampled = (await take(xmlRecords(f, spec), sampleRows))
        .filter((r): r is RawRecord => 'values' in r)
        .map((r) => r.values)
      columns = columnsOf(sampled)
      recs = scalarsOnly(sampled)
    }
    apply(config, proposeFields(recs, false), findings, questions)
  } else if (type === 'pdf') {
    const maxBytes = 67_108_864
    const lineTolerance = 2
    // The first pages show the layout; `break` closes the document through the generator's finally.
    const pages: PdfLine[][] = []
    for await (const p of pdfPages(f, { maxBytes })) {
      pages.push(groupLines(p.items, lineTolerance))
      if (pages.length >= 5) break
    }
    const p = proposePdf(pages)
    findings.push(...p.findings)
    questions.push(...p.questions)
    config['options'] = p.options ?? {}
    let recs: JsonObject[] = []
    if (p.options !== undefined) {
      const spec: Extract<FormatSpec, { kind: 'pdf' }> = {
        kind: 'pdf',
        header: {
          required: (p.options['header'] as { required: string[] }).required,
          repeats: true,
        },
        columns: p.options['columns'] as { name: string; from: number; to: number }[],
        rowAnchor: p.options['rowAnchor'] as string,
        ignoreLines: [],
        lineTolerance,
        nullTokens: [''],
        maxBytes,
      }
      recs = (await take(pdfRecords(f, spec, noop), sampleRows))
        .filter((r): r is RawRecord => 'values' in r)
        .map((r) => r.values)
      columns = (p.options['columns'] as { name: string }[]).map((c) => c.name)
    }
    apply(config, proposeFields(recs, false), findings, questions)
  } else {
    const text = h.toString('utf8').replace(/^\ufeff/, '')
    const firstLines = text
      .split(/\r?\n/)
      .filter((l) => l.trim() !== '')
      .slice(0, 3)
    const parses = (l: string): boolean => {
      try {
        JSON.parse(l)
        return true
      } catch {
        return false
      }
    }
    const lines = firstLines.length > 1 && firstLines.every(parses)
    const options: JsonObject = {}
    let readable = true
    if (lines) options['lines'] = true
    else if (text.trimStart().startsWith('{')) {
      const p = await arrayPath(f)
      if (p !== undefined) options['records'] = p
      else {
        readable = false
        questions.push({
          property: '/options/records',
          message:
            'the document root is an object with no single array property; set the dotted path to the record array',
        })
      }
    }
    config['options'] = options
    const spec: Extract<FormatSpec, { kind: 'json' }> = {
      kind: 'json',
      encoding: 'utf-8',
      lines,
      ...(typeof options['records'] === 'string' ? { records: options['records'] } : {}),
    }
    const recs = readable
      ? (await take(jsonRecords(f, spec), sampleRows))
          .filter((r): r is RawRecord => 'values' in r)
          .map((r) => r.values)
      : []
    columns = columnsOf(recs)
    apply(config, proposeFields(recs, true), findings, questions)
  }
  return { type, config, findings, questions, columns }
}
