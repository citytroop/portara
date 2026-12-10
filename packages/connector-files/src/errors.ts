import type { ErrorClass } from '@portara-io/core'

/** No file matches, or a file cannot be read. The caller's path, not an engine bug. */
export class FileAccessError extends Error {
  constructor(
    public readonly path: string,
    detail: string,
  ) {
    super(`${path}: ${detail}`)
    this.name = 'FileAccessError'
  }
}

/** The engine's YAML asks for something this engine cannot do. Never retried. */
export class ConfigError extends Error {
  readonly errorClass: ErrorClass = 'terminal'

  constructor(message: string) {
    super(message)
    this.name = 'ConfigError'
  }
}

export interface ParseFailure {
  file: string
  /**
   * 1-based row in the file: the line for CSV/NDJSON, the sheet row for XLSX,
   * the array index + 1 for JSON. 0 when the failure is not tied to a row.
   */
  row: number
  column?: string
  reason: string
}

/** Tells a row failure from a record or a payload: the three fields every ParseFailure has, with their types. */
export function isParseFailure(r: unknown): r is ParseFailure {
  const f = r as Partial<ParseFailure> | null
  return (
    typeof f === 'object' &&
    f !== null &&
    typeof f.reason === 'string' &&
    typeof f.file === 'string' &&
    typeof f.row === 'number'
  )
}

/** One row could not be parsed and `onError` is `fail`; or a structural failure of the whole file. */
export class FileParseError extends Error {
  readonly file: string
  readonly row: number
  readonly column: string | undefined
  readonly reason: string

  constructor(f: ParseFailure) {
    super(
      f.column === undefined
        ? `${f.file} row ${f.row}: ${f.reason}`
        : `${f.file} row ${f.row} column "${f.column}": ${f.reason}`,
    )
    this.name = 'FileParseError'
    this.file = f.file
    this.row = f.row
    this.column = f.column
    this.reason = f.reason
  }
}

/** More rejected rows than `maxRejects` allows. */
export class RejectLimitError extends Error {
  constructor(
    public readonly count: number,
    public readonly max: number,
  ) {
    super(`${count} rejected rows exceed maxRejects ${max}`)
    this.name = 'RejectLimitError'
  }
}
