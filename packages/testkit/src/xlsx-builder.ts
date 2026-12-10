import { zipSync } from 'fflate'

export type Cell =
  | string
  | number
  | boolean
  | null
  | { date: string }
  | { formula: string; result?: number }
  | { error: string }
  | { inline: string }
  | { rich: string[] }

export interface SheetSpec {
  name: string
  rows: Cell[][]
  hidden?: boolean
  /** Emit styled empty rows up to this row number (what Excel exports do). */
  padRowsTo?: number
  /** Emit styled empty cells up to this many columns on every row. */
  padColumnsTo?: number
  /** Omit the <dimension> element. */
  noDimension?: boolean
}

export interface WorkbookSpec {
  sheets: SheetSpec[]
  date1904?: boolean
  sharedStringsFirst?: boolean
}

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export function columnLetter(index: number): string {
  let s = ''
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    s = String.fromCharCode(65 + ((n - 1) % 26)) + s
  }
  return s
}

const MS_PER_DAY = 86_400_000
function serialOf(iso: string, date1904: boolean): number {
  const t = Date.parse(iso.length === 10 ? `${iso}T00:00:00Z` : iso)
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30)
  const days = (t - epoch) / MS_PER_DAY
  // Excel's 1900 system: dates before its phantom 29 Feb 1900 are one serial lower.
  return !date1904 && days < 61 ? days - 1 : days
}

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

/** Styles: xf 0 general, xf 1 date (numFmt 14), xf 2 two decimals (numFmt 2). */
const STYLES = `${XML}<styleSheet xmlns="${NS}"><fonts count="1"><font/></fonts><fills count="1"><fill/></fills><borders count="1"><border/></borders><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/><xf numFmtId="2" applyNumberFormat="1"/></cellXfs></styleSheet>`

const RICH = '\u0000rich:'

/**
 * A minimal .xlsx: one workbook, N sheets, shared strings for plain text,
 * three styles. Deterministic bytes (fixed zip mtime), so fixtures built from
 * the same spec hash the same.
 */
export function buildXlsx(spec: WorkbookSpec): Uint8Array {
  const shared: string[] = []
  const sharedIndex = new Map<string, number>()
  const sst = (s: string): number => {
    let i = sharedIndex.get(s)
    if (i === undefined) {
      i = shared.push(s) - 1
      sharedIndex.set(s, i)
    }
    return i
  }
  const date1904 = spec.date1904 ?? false

  const cellXml = (ref: string, c: Cell | undefined): string => {
    if (c === undefined || c === null) return `<c r="${ref}" s="0"/>`
    if (typeof c === 'string') return `<c r="${ref}" t="s"><v>${sst(c)}</v></c>`
    if (typeof c === 'number') return `<c r="${ref}" s="2"><v>${String(c)}</v></c>`
    if (typeof c === 'boolean') return `<c r="${ref}" t="b"><v>${c ? 1 : 0}</v></c>`
    if ('date' in c) return `<c r="${ref}" s="1"><v>${String(serialOf(c.date, date1904))}</v></c>`
    if ('formula' in c) {
      const v = c.result === undefined ? '' : `<v>${String(c.result)}</v>`
      return `<c r="${ref}"><f>${esc(c.formula)}</f>${v}</c>`
    }
    if ('error' in c) return `<c r="${ref}" t="e"><v>${esc(c.error)}</v></c>`
    if ('inline' in c) return `<c r="${ref}" t="inlineStr"><is><t>${esc(c.inline)}</t></is></c>`
    return `<c r="${ref}" t="s"><v>${sst(RICH + c.rich.join('\u0000'))}</v></c>`
  }

  const sheetXml = (sheet: SheetSpec): string => {
    const rows: string[] = []
    const rowCount = Math.max(sheet.rows.length, sheet.padRowsTo ?? 0)
    let maxCols = sheet.padColumnsTo ?? 0
    for (const r of sheet.rows) maxCols = Math.max(maxCols, r.length)
    for (let ri = 0; ri < rowCount; ri++) {
      const cells = sheet.rows[ri] ?? []
      const width = Math.max(cells.length, sheet.padColumnsTo ?? 0)
      const out: string[] = []
      for (let ci = 0; ci < width; ci++)
        out.push(cellXml(`${columnLetter(ci)}${ri + 1}`, cells[ci]))
      rows.push(`<row r="${ri + 1}">${out.join('')}</row>`)
    }
    const dim =
      sheet.noDimension === true
        ? ''
        : `<dimension ref="A1:${columnLetter(Math.max(maxCols, 1) - 1)}${Math.max(rowCount, 1)}"/>`
    return `${XML}<worksheet xmlns="${NS}">${dim}<sheetData>${rows.join('')}</sheetData></worksheet>`
  }

  const sheets = spec.sheets.map((s) => sheetXml(s))
  const siXml = (s: string): string =>
    s.startsWith(RICH)
      ? `<si>${s
          .slice(RICH.length)
          .split('\u0000')
          .map((run) => `<r><rPr><b/></rPr><t xml:space="preserve">${esc(run)}</t></r>`)
          .join('')}</si>`
      : `<si><t xml:space="preserve">${esc(s)}</t></si>`
  const sstXml = `${XML}<sst xmlns="${NS}" count="${shared.length}" uniqueCount="${shared.length}">${shared.map(siXml).join('')}</sst>`
  const workbook = `${XML}<workbook xmlns="${NS}" xmlns:r="${REL}"><workbookPr${date1904 ? ' date1904="1"' : ''}/><sheets>${spec.sheets
    .map(
      (s, i) =>
        `<sheet name="${esc(s.name)}" sheetId="${i + 1}"${s.hidden === true ? ' state="hidden"' : ''} r:id="rId${i + 1}"/>`,
    )
    .join('')}</sheets></workbook>`
  const rels = `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${spec.sheets
    .map(
      (_, i) =>
        `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
    )
    .join(
      '',
    )}<Relationship Id="rIdS" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rIdT" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`
  const types = `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${spec.sheets
    .map(
      (_, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    )
    .join(
      '',
    )}<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`
  const rootRels = `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`

  const enc = (s: string): Uint8Array => new TextEncoder().encode(s)
  const files: Record<string, Uint8Array> = {}
  files['[Content_Types].xml'] = enc(types)
  files['_rels/.rels'] = enc(rootRels)
  files['xl/workbook.xml'] = enc(workbook)
  files['xl/_rels/workbook.xml.rels'] = enc(rels)
  if (spec.sharedStringsFirst === true) files['xl/sharedStrings.xml'] = enc(sstXml)
  sheets.forEach((xml, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = enc(xml)
  })
  if (spec.sharedStringsFirst !== true) files['xl/sharedStrings.xml'] = enc(sstXml)
  files['xl/styles.xml'] = enc(STYLES)
  return zipSync(files, { level: 6, mtime: new Date('2026-01-01T00:00:00Z') })
}
