import type { JsonObject, JsonValue } from '@portara-io/core'

import type { ParseFailure } from '../errors.js'
import type { FileRef, HeaderSpec, RawRecord, TabularFormatBase } from '../plan.js'

/** One physical row from a tabular reader: 1-based row number, cells left to right (trailing empties may be omitted). */
export interface Row {
  row: number
  cells: JsonValue[]
}

const isBlank = (v: JsonValue | undefined): boolean =>
  v === undefined || v === null || (typeof v === 'string' && v.trim() === '')

interface Header {
  /** Column name per cell index; `undefined` for an empty header cell. */
  names: (string | undefined)[]
  width: number
}

function headerFrom(
  cells: JsonValue[],
  columns: string[] | undefined,
  row: number,
  file: string,
): Header | ParseFailure {
  const names =
    columns ?? cells.map((c) => (typeof c === 'string' ? c.trim() : c === null ? '' : String(c)))
  const seen = new Set<string>()
  for (const n of names) {
    if (n === '') continue
    if (seen.has(n)) return { file, row, reason: `duplicate header name "${n}"` }
    seen.add(n)
  }
  return { names: names.map((n) => (n === '' ? undefined : n)), width: names.length }
}

const notFound = (file: string, row: number, header: HeaderSpec): ParseFailure => ({
  file,
  row,
  reason: `no header row with columns ${header.required.join(', ')} in the first ${header.searchRows} rows`,
})

/**
 * Named records out of physical rows: the header (fixed row, located by
 * content, or `columns`), empty rows skipped and counted, empty-header columns
 * dropped, width checked, null tokens applied. Failures are yielded, not thrown.
 */
export async function* tabularRecords(
  rows: AsyncIterable<Row>,
  spec: TabularFormatBase & { relaxColumnCount?: boolean },
  header: HeaderSpec | undefined,
  file: FileRef,
  onEmpty: () => void,
): AsyncIterable<RawRecord | ParseFailure> {
  let h: Header | undefined
  const nulls = new Set(spec.nullTokens)
  if (spec.headerRow === 0 && header === undefined) {
    const built = headerFrom([], spec.columns ?? [], 0, file.name)
    if ('reason' in built) {
      yield built
      return
    }
    h = built
  }
  let lastRow = 0
  for await (const r of rows) {
    lastRow = r.row
    if (h === undefined) {
      const isHeader =
        header !== undefined
          ? r.row <= header.searchRows &&
            header.required.every((n) =>
              r.cells.some((c) => typeof c === 'string' && c.trim() === n),
            )
          : r.row === spec.headerRow
      if (!isHeader) {
        if (header !== undefined && r.row > header.searchRows) {
          yield notFound(file.name, r.row, header)
          return
        }
        continue
      }
      const built = headerFrom(r.cells, spec.columns, r.row, file.name)
      if ('reason' in built) {
        yield built
        return
      }
      h = built
      continue
    }
    if (r.cells.every((c) => isBlank(c))) {
      onEmpty()
      continue
    }
    // Trailing blank cells beyond the header are not "more cells": a sheet
    // pads rows with styled empty cells.
    let width = r.cells.length
    while (width > h.width && isBlank(r.cells[width - 1])) width--
    if (width > h.width) {
      yield { file: file.name, row: r.row, reason: `expected ${h.width} cells, got ${width}` }
      continue
    }
    if (width < h.width && spec.relaxColumnCount !== true) {
      yield { file: file.name, row: r.row, reason: `expected ${h.width} cells, got ${width}` }
      continue
    }
    const values: JsonObject = {}
    let stray: number | undefined
    h.names.forEach((name, i) => {
      const cell = i < r.cells.length ? (r.cells[i] as JsonValue) : null
      if (name === undefined) {
        if (!isBlank(cell) && stray === undefined) stray = i
        return
      }
      values[name] = typeof cell === 'string' && nulls.has(cell) ? null : cell
    })
    if (stray !== undefined) {
      yield {
        file: file.name,
        row: r.row,
        column: String(stray + 1),
        reason: 'value under an empty header',
      }
      continue
    }
    yield { values, file, row: r.row }
  }
  if (h === undefined && header !== undefined) yield notFound(file.name, lastRow, header)
  // A fixed header row the file never reached is a layout mismatch, not an
  // empty file: reporting zero rows would burn the file into the watermark.
  if (h === undefined && header === undefined && spec.headerRow > 0 && lastRow > 0) {
    yield {
      file: file.name,
      row: lastRow,
      reason: `headerRow ${spec.headerRow} is beyond the last row (${lastRow})`,
    }
  }
}
