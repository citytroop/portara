import { createReadStream } from 'node:fs'
import { StringDecoder } from 'node:string_decoder'

import type { RowEnvelope } from '../types/row.js'
import type { RowFailure } from '../types/transform.js'

import {
  type BatchRecord,
  type EndRecord,
  type HeaderRecord,
  isNdjsonRecord,
  type NdjsonRecord,
} from './records.js'

/** The file ends with a partial line: a writer crashed mid-record. */
export class NdjsonTruncatedError extends Error {
  constructor(
    public readonly path: string,
    public readonly line: number,
    public readonly partial: string,
  ) {
    super(`${path}: truncated record at line ${line} (${partial.length} bytes without newline)`)
    this.name = 'NdjsonTruncatedError'
  }
}

/** A complete line that is not a valid Portara record. */
export class NdjsonParseError extends Error {
  constructor(
    public readonly path: string,
    public readonly line: number,
    detail: string,
  ) {
    super(`${path}: invalid record at line ${line}: ${detail}`)
    this.name = 'NdjsonParseError'
  }
}

/**
 * Stream records from a file. Every complete line is yielded before a trailing
 * partial line raises NdjsonTruncatedError, so a caller can recover everything
 * that was durably written.
 */
export function readNdjson(path: string): AsyncIterable<NdjsonRecord> {
  return readNdjsonLines(createReadStream(path, { encoding: 'utf8' }), path)
}

/** The path-less core of the reader: any line source (stdin, a socket); `label` names it in errors. */
export async function* readNdjsonLines(
  source: AsyncIterable<string | Buffer>,
  label: string,
): AsyncIterable<NdjsonRecord> {
  let remainder = ''
  let lineNo = 0
  const decoder = new StringDecoder('utf8')
  const lines = function* (text: string): Generator<string> {
    remainder += text
    let nl: number
    while ((nl = remainder.indexOf('\n')) !== -1) {
      const line = remainder.slice(0, nl)
      remainder = remainder.slice(nl + 1)
      lineNo += 1
      yield line
    }
  }
  for await (const chunk of source) {
    for (const line of lines(typeof chunk === 'string' ? chunk : decoder.write(chunk))) {
      if (line.trim() !== '') yield parseLine(label, lineNo, line)
    }
  }
  remainder += decoder.end()
  if (remainder.trim() !== '') throw new NdjsonTruncatedError(label, lineNo + 1, remainder)
}

function parseLine(path: string, lineNo: number, line: string): NdjsonRecord {
  let value: unknown
  try {
    value = JSON.parse(line)
  } catch (err) {
    throw new NdjsonParseError(path, lineNo, (err as Error).message)
  }
  if (!isNdjsonRecord(value)) throw new NdjsonParseError(path, lineNo, 'unknown record type')
  return value
}

export interface CollectedNdjson {
  header?: HeaderRecord
  /** Rows that were followed by their `batch` line — the durably checkpointed rows. */
  rows: RowEnvelope[]
  batches: BatchRecord[]
  end?: EndRecord
  /** Rows written after the last `batch` line (an interrupted batch). Never part of `rows`. */
  pending: RowEnvelope[]
  /** Failed lines that were followed by their `batch` line. */
  failures: RowFailure[]
  /** Failed lines written after the last `batch` line. Never part of `failures`. */
  pendingFailures: RowFailure[]
  /** True when the `end` record was seen. */
  complete: boolean
  /** True when the file ended with a partial line (only with `tolerateTruncation`). */
  truncated: boolean
}

export interface CollectOptions {
  /** Return what was readable instead of throwing NdjsonTruncatedError. */
  tolerateTruncation?: boolean
}

/** Load a whole file into memory (tests, small debug outputs). */
export async function collectNdjson(
  path: string,
  opts: CollectOptions = {},
): Promise<CollectedNdjson> {
  const out: CollectedNdjson = {
    rows: [],
    batches: [],
    pending: [],
    failures: [],
    pendingFailures: [],
    complete: false,
    truncated: false,
  }
  let current: RowEnvelope[] = []
  let currentFailures: RowFailure[] = []
  try {
    for await (const rec of readNdjson(path)) {
      switch (rec.type) {
        case 'header':
          out.header = rec
          break
        case 'row':
          current.push(rec.row)
          break
        case 'failed':
          currentFailures.push(rec.failure)
          break
        case 'batch':
          out.rows.push(...current)
          current = []
          out.failures.push(...currentFailures)
          currentFailures = []
          out.batches.push(rec)
          break
        case 'end':
          out.end = rec
          out.complete = true
          break
      }
    }
  } catch (err) {
    if (err instanceof NdjsonTruncatedError && opts.tolerateTruncation) out.truncated = true
    else throw err
  }
  out.pending = current
  out.pendingFailures = currentFailures
  return out
}
