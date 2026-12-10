import { parse } from 'csv-parse'
import { createReadStream } from 'node:fs'
import { Readable } from 'node:stream'

import type { FileRef, FormatSpec } from '../plan.js'
import type { Row } from './tabular.js'

import { decodeStream } from '../decode.js'
import { FileParseError } from '../errors.js'

type CsvSpec = Extract<FormatSpec, { kind: 'csv' }>

interface Parsed {
  record: string[]
  info: { lines: number }
}

/**
 * Physical CSV rows. Width and header rules are the tabular pipeline's job, so
 * csv-parse runs with relaxed column counts; an empty line becomes an empty
 * row so the pipeline can count it. Structural errors (an unclosed quote) are
 * thrown: the file cannot be resynchronised past them.
 */
export async function* csvRows(file: FileRef, spec: CsvSpec): AsyncIterable<Row> {
  const parser = parse({
    delimiter: spec.delimiter,
    quote: spec.quote,
    escape: spec.escape,
    bom: false,
    columns: false,
    relax_column_count: true,
    skip_empty_lines: false,
    info: true,
    // Listed explicitly: auto-detection locks onto the first ending it sees, and
    // hand-edited exports mix CRLF and LF.
    record_delimiter: ['\r\n', '\n', '\r'],
  })
  const text = Readable.from(decodeStream(createReadStream(file.path), spec.encoding, file.name))
  let line = 1
  text.on('error', (err: Error) => parser.destroy(err))
  text.pipe(parser)
  try {
    for await (const item of parser as AsyncIterable<Parsed>) {
      const cells = item.record.length === 1 && item.record[0] === '' ? [] : item.record
      yield { row: line, cells }
      // csv-parse's `lines` is the count consumed so far, i.e. the record's last line.
      line = item.info.lines + 1
    }
  } catch (err) {
    const e = err as { name?: string; code?: string; lines?: number; index?: number }
    if (e.name === 'FileParseError' || e.name === 'ConfigError') throw err
    // csv-parse's message quotes the offending field; only its code and position leave the reader.
    const at = e.lines ?? line
    const column = typeof e.index === 'number' ? `, column ${e.index + 1}` : ''
    throw new FileParseError({
      file: file.name,
      row: at,
      reason: `${e.code ?? 'CSV_ERROR'} (line ${at}${column})`,
    })
  }
}
