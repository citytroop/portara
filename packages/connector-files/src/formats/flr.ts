import type { JsonObject } from '@portara-io/core'

import { createReadStream } from 'node:fs'

import type { ParseFailure } from '../errors.js'
import type { FileRef, FormatSpec, RawRecord } from '../plan.js'

import { decodeStream } from '../decode.js'

type FlrSpec = Extract<FormatSpec, { kind: 'flr' }>

interface Physical {
  /** 1-based line, or block when the file has no line breaks. */
  row: number
  text: string
}

const stripCr = (s: string): string => (s.endsWith('\r') ? s.slice(0, -1) : s)

/** Physical records: lines (LF or CRLF), or blocks of `recordLength` characters. */
async function* physical(file: FileRef, spec: FlrSpec): AsyncIterable<Physical> {
  const text = decodeStream(createReadStream(file.path), spec.encoding, file.name)
  let row = 0
  let buf = ''
  if (spec.recordSeparator === 'none') {
    const n = spec.recordLength as number
    for await (const chunk of text) {
      buf += chunk
      while (buf.length >= n) {
        row++
        yield { row, text: buf.slice(0, n) }
        buf = buf.slice(n)
      }
    }
    // A line break after the last block is tolerated; anything else is a short record.
    if (buf.replace(/[\r\n]+$/, '') !== '') yield { row: row + 1, text: buf }
    return
  }
  for await (const chunk of text) {
    buf += chunk
    let i: number
    while ((i = buf.indexOf('\n')) >= 0) {
      row++
      yield { row, text: stripCr(buf.slice(0, i)) }
      buf = buf.slice(i + 1)
    }
  }
  if (buf !== '') yield { row: row + 1, text: stripCr(buf) }
}

/** Drops the first `top` and the last `bottom` records, counting each through `onSkipped`. */
async function* body(
  records: AsyncIterable<Physical>,
  top: number,
  bottom: number,
  onSkipped: () => void,
): AsyncIterable<Physical> {
  const held: Physical[] = []
  for await (const r of records) {
    if (r.row <= top) {
      onSkipped()
      continue
    }
    held.push(r)
    if (held.length > bottom) yield held.shift() as Physical
  }
  for (const _record of held) onSkipped()
}

/**
 * Records of a fixed-length file: positional skips, blank records counted as
 * empty, the `include` marker filter, the length check, then one value per
 * declared column — trimmed, blank and null tokens read as null. Failures are
 * yielded, not thrown.
 */
export async function* flrRecords(
  file: FileRef,
  spec: FlrSpec,
  onEmpty: () => void,
  onSkipped: () => void,
): AsyncIterable<RawRecord | ParseFailure> {
  const nulls = new Set(spec.nullTokens)
  const inc = spec.include
  const records = body(physical(file, spec), spec.skipLines, spec.skipFooterLines, onSkipped)
  for await (const r of records) {
    if (r.text.trim() === '') {
      onEmpty()
      continue
    }
    if (
      inc !== undefined &&
      r.text.slice(inc.start - 1, inc.start - 1 + inc.length) !== inc.equals
    ) {
      onSkipped()
      continue
    }
    if (spec.recordLength !== undefined && r.text.length !== spec.recordLength) {
      yield {
        file: file.name,
        row: r.row,
        reason: `expected a record of ${spec.recordLength} characters, got ${r.text.length}`,
      }
      continue
    }
    const values: JsonObject = {}
    let failure: ParseFailure | undefined
    for (const c of spec.columns) {
      const end = c.start - 1 + c.length
      if (r.text.length < end) {
        if (spec.relaxLineLength) {
          values[c.name] = null
          continue
        }
        failure = {
          file: file.name,
          row: r.row,
          column: c.name,
          reason: `record too short: column needs ${end} characters, the record has ${r.text.length}`,
        }
        break
      }
      const v = r.text.slice(c.start - 1, end).trim()
      values[c.name] = v === '' || nulls.has(v) ? null : v
    }
    yield failure ?? { values, file, row: r.row }
  }
}
