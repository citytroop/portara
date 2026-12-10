import type { JsonObject } from '@portara-io/core'

import type { PdfLine } from '../formats/pdf-layout.js'
import type { Finding, Question } from './tabular.js'

export interface PdfProposal {
  /** Undefined when no header line was found. */
  options: JsonObject | undefined
  findings: Finding[]
  questions: Question[]
}

interface Segment {
  from: number
  to: number
  text: string
}

/** Pieces closer than this many points are one segment (one cell's words). */
const WORD_GAP = 3
/** A column title has a letter and no digit: rows carry dates and amounts, so a cell with a digit is a value. */
const isTitle = (text: string): boolean => /\p{L}/u.test(text) && !/\d/.test(text)

function segments(line: PdfLine): Segment[] {
  const out: Segment[] = []
  for (const it of line.items) {
    if (it.text.trim() === '') continue
    const last = out[out.length - 1]
    if (last !== undefined && it.x - last.to <= WORD_GAP) {
      last.to = Math.max(last.to, it.x + it.width)
      last.text = `${last.text} ${it.text}`.replace(/\s+/g, ' ').trim()
    } else {
      out.push({ from: it.x, to: it.x + it.width, text: it.text.replace(/\s+/g, ' ').trim() })
    }
  }
  return out
}

/** The cut between two header cells: the middle of the widest stretch that the fewest rows cross. */
function cut(from: number, to: number, rows: Segment[][]): { x: number; clean: boolean } {
  const lo = Math.ceil(from)
  const hi = Math.floor(to)
  if (hi <= lo) return { x: Math.round((from + to) / 2), clean: false }
  const crossing = (x: number): number =>
    rows.reduce((n, r) => n + (r.some((s) => s.from < x && x < s.to) ? 1 : 0), 0)
  let best = { start: lo, end: lo, crossings: Number.POSITIVE_INFINITY }
  let run: typeof best | undefined
  for (let x = lo; x <= hi; x++) {
    const c = crossing(x)
    if (run !== undefined && run.crossings === c) run.end = x
    else run = { start: x, end: x, crossings: c }
    const better =
      run.crossings < best.crossings ||
      (run.crossings === best.crossings && run.end - run.start > best.end - best.start)
    if (better) best = { ...run }
  }
  return { x: Math.round((best.start + best.end) / 2), clean: best.crossings === 0 }
}

const QUESTIONS: Question[] = [
  {
    property: '/options/ignoreLines',
    message:
      'list a pattern for every line inside the table that is not a row (page numbers, carried-forward balances); detection cannot tell them from rows',
  },
  {
    property: '/options/endBefore',
    message:
      'if text follows the table on a page (totals, notes), give the pattern of its first line',
  },
]

/**
 * A table layout for a text PDF, from its lines alone: the header is the widest
 * line of two or more titles (cells with a letter and no digit) followed by a row; each column
 * runs between cuts placed where the fewest rows have text. Header names are
 * structure; no value of the file is kept.
 */
export function proposePdf(pages: PdfLine[][]): PdfProposal {
  let found: { header: Segment[]; rows: Segment[][] } | undefined
  for (const lines of pages) {
    const segs = lines.map(segments)
    for (let i = 0; i < segs.length - 1; i++) {
      const s = segs[i] as Segment[]
      const titles = s.length >= 2 && s.every((x) => isTitle(x.text))
      if (!titles || (segs[i + 1] as Segment[]).length < 2) continue
      if (found === undefined || s.length > found.header.length) {
        found = { header: s, rows: segs.slice(i + 1).filter((r) => r.length >= 2) }
      }
    }
    if (found !== undefined) break
  }
  if (found === undefined) {
    return {
      options: undefined,
      findings: [],
      questions: [
        {
          property: '/options/columns',
          message:
            'no header line found (a line of two or more titles without digits, followed by a row); give the column edges by hand',
        },
      ],
    }
  }
  const { header, rows } = found
  const all = [header, ...rows].flat()
  const left = Math.max(0, Math.floor(Math.min(...all.map((s) => s.from))) - 2)
  const right = Math.ceil(Math.max(...all.map((s) => s.to))) + 2
  const cuts = header.slice(1).map((h, i) => cut((header[i] as Segment).to, h.from, rows))
  const edges = [left, ...cuts.map((c) => c.x), right]
  const columns = header.map((h, i) => ({
    name: h.text,
    from: edges[i] as number,
    to: edges[i + 1] as number,
  }))
  const first = columns[0] as { name: string; from: number; to: number }
  const anchored = rows.every((r) => r.some((s) => s.from >= first.from && s.from < first.to))
  const names = columns.map((c) => c.name)
  return {
    options: { header: { required: names }, columns, rowAnchor: first.name },
    findings: [
      { property: '/options/header/required', value: names, confidence: 0.8 },
      {
        property: '/options/columns',
        value: columns.length,
        confidence: cuts.every((c) => c.clean) ? 0.8 : 0.5,
      },
      { property: '/options/rowAnchor', value: first.name, confidence: anchored ? 0.7 : 0.4 },
    ],
    questions: QUESTIONS,
  }
}
