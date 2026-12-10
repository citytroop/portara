import type { FormatSpec } from '../plan.js'

type PdfSpec = Extract<FormatSpec, { kind: 'pdf' }>

/** One piece of text from the PDF's text layer. */
export interface TextItem {
  text: string
  /** Points from the left edge of the page. */
  x: number
  /** Points from the top edge of the page to the baseline. */
  y: number
  width: number
}

export interface PdfLine {
  y: number
  /** Left to right, blank pieces included: they carry the spaces between words. */
  items: TextItem[]
  /** The line's text with whitespace collapsed. */
  text: string
}

/** One table row: its cells in column order ('' for an empty cell), or why it could not be read. */
export type PdfRow =
  { page: number; line: number; cells: string[] } | { page: number; line: number; reason: string }

const collapse = (s: string): string => s.replace(/\s+/g, ' ').trim()

/** Points a piece may overhang into another declared column before its row fails. */
const SPAN_TOLERANCE = 1

/** Pieces whose baselines are within `tolerance` points of a line's first piece form that line; lines run top to bottom. */
export function groupLines(items: TextItem[], tolerance: number): PdfLine[] {
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x)
  const groups: TextItem[][] = []
  let anchor = Number.NEGATIVE_INFINITY
  for (const it of sorted) {
    const last = groups[groups.length - 1]
    if (last === undefined || it.y - anchor > tolerance) {
      groups.push([it])
      anchor = it.y
    } else last.push(it)
  }
  return groups
    .map((g) => {
      const its = g.sort((a, b) => a.x - b.x)
      return {
        y: (its[0] as TextItem).y,
        items: its,
        text: collapse(its.map((i) => i.text).join('')),
      }
    })
    .filter((l) => l.text !== '')
}

interface Open {
  page: number
  line: number
  cells: string[]
}

/**
 * Turns the lines of each page into table rows, by the YAML alone: the header
 * line by its required names, columns by their x ranges, a new row at every
 * line with a value in the anchor column, other lines appended to the row
 * above. Holds the state that spans pages: the running line number and
 * whether the header has been seen.
 */
export class PdfTable {
  headerSeen = false
  private lineNo = 0
  private readonly ignore: RegExp[]
  private readonly endBefore: RegExp | undefined
  private readonly anchor: number

  constructor(private readonly spec: PdfSpec) {
    this.ignore = spec.ignoreLines.map((p) => new RegExp(p, 'u'))
    this.endBefore = spec.endBefore === undefined ? undefined : new RegExp(spec.endBefore, 'u')
    this.anchor =
      spec.rowAnchor === undefined ? -1 : spec.columns.findIndex((c) => c.name === spec.rowAnchor)
  }

  private isHeader(line: PdfLine): boolean {
    const h = this.spec.header
    return h !== undefined && h.required.every((n) => line.text.includes(n))
  }

  page(lines: PdfLine[], page: number): { rows: PdfRow[]; hasHeader: boolean } {
    const { header, columns, area } = this.spec
    const rows: PdfRow[] = []
    let inTable = header === undefined || (!header.repeats && this.headerSeen)
    let hasHeader = false
    // `undefined`: no row yet on this page. `null`: the row above failed; its continuation lines go with it.
    let open: Open | null | undefined
    const base = this.lineNo
    this.lineNo += lines.length
    for (const [i, line] of lines.entries()) {
      const n = base + i + 1
      if (area !== undefined && (line.y < area.top || line.y > area.bottom)) continue
      if (this.ignore.some((re) => re.test(line.text))) continue
      if (this.isHeader(line)) {
        inTable = true
        hasHeader = true
        this.headerSeen = true
        continue
      }
      if (!inTable) continue
      if (this.endBefore?.test(line.text)) break
      const parts: string[][] = columns.map(() => [])
      let reason: string | undefined
      for (const it of line.items) {
        const blank = it.text.trim() === ''
        if (!blank && it.text.includes('�')) {
          reason ??= 'text the PDF cannot map to characters'
        }
        const mid = it.x + it.width / 2
        const c = columns.findIndex((col) => mid >= col.from && mid < col.to)
        if (c >= 0) {
          const cell = parts[c] as string[]
          cell.push(it.text)
          const spans = columns.some(
            (col, k) =>
              k !== c &&
              Math.min(it.x + it.width, col.to) - Math.max(it.x, col.from) > SPAN_TOLERANCE,
          )
          if (!blank && spans) reason ??= `text spans two columns at x ${Math.round(it.x)}`
        } else if (!blank) reason ??= `text outside every column at x ${Math.round(it.x)}`
      }
      const cells = parts.map((p) => collapse(p.join('')))
      const anchored = this.anchor < 0 || cells[this.anchor] !== ''
      if (reason !== undefined) {
        // A broken continuation line breaks the row it belongs to.
        if (anchored && open) rows.push(open)
        rows.push({ page, line: anchored || !open ? n : open.line, reason })
        open = null
        continue
      }
      if (anchored) {
        if (open) rows.push(open)
        open = { page, line: n, cells }
      } else if (open === undefined) {
        rows.push({ page, line: n, reason: 'a continuation line comes before any row' })
      } else if (open !== null) {
        open.cells = open.cells.map((c, k) => {
          const more = cells[k] as string
          return more === '' ? c : c === '' ? more : `${c} ${more}`
        })
      }
    }
    if (open) rows.push(open)
    return { rows, hasHeader }
  }
}
