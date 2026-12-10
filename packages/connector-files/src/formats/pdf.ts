import type { JsonObject } from '@portara-io/core'

import { readFile } from 'node:fs/promises'
import { getDocumentProxy } from 'unpdf'

import type { ParseFailure } from '../errors.js'
import type { FileRef, FormatSpec, RawRecord } from '../plan.js'

import { FileParseError } from '../errors.js'
import { groupLines, PdfTable, type TextItem } from './pdf-layout.js'

type PdfSpec = Extract<FormatSpec, { kind: 'pdf' }>

interface RawItem {
  str?: string
  transform?: number[]
  width?: number
}

export interface PdfPage {
  page: number
  items: TextItem[]
}

/**
 * The text layer of a PDF, page by page, with positions measured from the
 * top-left corner. The whole file is held in memory, so its size is capped.
 * Fails closed on anything that is not a horizontal text layer: an encrypted
 * or unreadable file, a rotated page, a page without text.
 */
export async function* pdfPages(
  file: FileRef,
  opts: { maxBytes: number; pages?: number[] },
): AsyncIterable<PdfPage> {
  const fail = (reason: string): FileParseError =>
    new FileParseError({ file: file.name, row: 0, reason })
  if (file.size > opts.maxBytes) {
    throw fail(`the PDF is ${file.size} bytes, over options.maxBytes (${opts.maxBytes})`)
  }
  let doc: Awaited<ReturnType<typeof getDocumentProxy>>
  try {
    doc = await getDocumentProxy(new Uint8Array(await readFile(file.path)), { verbosity: 0 })
  } catch (err) {
    const e = err as Error
    throw fail(
      e.name === 'PasswordException' ? 'the PDF is encrypted' : `not a readable PDF: ${e.message}`,
    )
  }
  try {
    const wanted = opts.pages ?? Array.from({ length: doc.numPages }, (_, i) => i + 1)
    // Every wanted page is checked before the first is read: no row is yielded from a run that fails.
    const missing = wanted.find((p) => p > doc.numPages)
    if (missing !== undefined) {
      throw fail(`options.pages names page ${missing}; the PDF has ${doc.numPages}`)
    }
    for (const p of wanted) {
      const page = await doc.getPage(p)
      if (page.rotate % 360 !== 0) throw fail(`page ${p} is rotated`)
      const [x0 = 0, , , y1 = 0] = page.view
      const content = await page.getTextContent()
      const items: TextItem[] = []
      for (const raw of content.items as RawItem[]) {
        if (raw.str === undefined || raw.transform === undefined) continue
        const [, b = 0, c = 0, , e = 0, f = 0] = raw.transform
        if (raw.str.trim() !== '' && (Math.abs(b) > 1e-6 || Math.abs(c) > 1e-6)) {
          throw fail(`page ${p} has text that is not horizontal`)
        }
        items.push({ text: raw.str, x: e - x0, y: y1 - f, width: raw.width ?? 0 })
      }
      if (!items.some((i) => i.text.trim() !== '')) throw fail(`page ${p} has no text layer`)
      yield { page: p, items }
    }
  } finally {
    await doc.loadingTask.destroy()
  }
}

/**
 * Records of a text PDF: one per table row, located by the YAML alone
 * (`PdfTable`). `onPage` reports every page read and whether it carried the
 * header line.
 */
export async function* pdfRecords(
  file: FileRef,
  spec: PdfSpec,
  onPage: (hasHeader: boolean) => void,
): AsyncIterable<RawRecord | ParseFailure> {
  const table = new PdfTable(spec)
  const nulls = new Set(spec.nullTokens)
  const pages = pdfPages(file, {
    maxBytes: spec.maxBytes,
    ...(spec.pages === undefined ? {} : { pages: spec.pages }),
  })
  for await (const { page, items } of pages) {
    const { rows, hasHeader } = table.page(groupLines(items, spec.lineTolerance), page)
    onPage(hasHeader)
    for (const r of rows) {
      if ('reason' in r) {
        yield { file: file.name, row: r.line, reason: `page ${r.page}: ${r.reason}` }
        continue
      }
      const values: JsonObject = {}
      spec.columns.forEach((col, i) => {
        const v = r.cells[i] as string
        values[col.name] = v === '' || nulls.has(v) ? null : v
      })
      yield { values, file, row: r.line }
    }
  }
  if (spec.header !== undefined && !table.headerSeen) {
    throw new FileParseError({
      file: file.name,
      row: 0,
      reason: `no page has a line with ${spec.header.required.join(', ')}`,
    })
  }
}
