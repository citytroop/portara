import type {
  DestinationEngineModule,
  JsonObject,
  JsonSchema,
  JsonValue,
  SchemaDiff,
  WriteDisposition,
} from '@portara-io/core'

import { canonicalize, DestinationConfigError } from '@portara-io/core'
import { stringify } from 'csv-stringify/sync'
import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'

import type { FileRef } from '../plan.js'

import { csvRows } from '../formats/csv.js'
import { csvManifest } from './manifest.js'
import { FileDestination, unreadableTarget, type FileTargetConfig } from './shared.js'

const refOf = (path: string): FileRef => ({ name: path, path, size: 0, mtime: '', hash: '' })

const cell = (v: JsonValue | undefined): string => {
  if (v === undefined || v === null) return ''
  if (typeof v === 'object') return JSON.stringify(canonicalize(v))
  return String(v)
}

/** Non-empty physical records of the file, header first. */
async function records(path: string): Promise<string[][]> {
  try {
    return await parseRecords(path)
  } catch (e) {
    if ((e as Error).name === 'DestinationConfigError') throw e
    throw unreadableTarget(path, 'CSV', (e as Error).message)
  }
}

async function parseRecords(path: string): Promise<string[][]> {
  const out: string[][] = []
  for await (const r of csvRows(refOf(path), {
    kind: 'csv',
    encoding: 'utf-8',
    delimiter: ',',
    quote: '"',
    escape: '"',
    headerRow: 1,
    nullTokens: [],
    relaxColumnCount: true,
  })) {
    if (r.cells.length > 0) out.push(r.cells.map((c) => cell(c)))
  }
  return out
}

class CsvDestination extends FileDestination {
  /** Existing columns not in the schema; kept (never dropped) when the file is rewritten. */
  private extras: string[] = []

  private cols(): string[] {
    return [...this.columns, ...this.extras]
  }

  protected override validate(rows: JsonObject[]): void {
    const known = new Set(this.cols())
    const unknown = new Set<string>()
    for (const r of rows) for (const k of Object.keys(r)) if (!known.has(k)) unknown.add(k)
    if (unknown.size > 0) {
      throw new DestinationConfigError(
        `csv has no column for field(s) ${[...unknown].join(', ')}; add them to the schema`,
      )
    }
  }

  protected head(): string {
    return stringify([this.cols()])
  }
  protected encode(rows: JsonObject[]): string {
    const cols = this.cols()
    return stringify(rows.map((r) => cols.map((c) => cell(r[c]))))
  }
  protected encodeAll(rows: JsonObject[]): string {
    return this.head() + (rows.length > 0 ? this.encode(rows) : '')
  }

  protected async readRows(): Promise<JsonObject[]> {
    const [header = [], ...body] = await records(this.path)
    this.extras = header.filter((h) => !this.columns.includes(h))
    return body.map((cells) => Object.fromEntries(header.map((h, i) => [h, cells[i] ?? ''])))
  }

  /**
   * A tool that omits the final newline still writes every column, so a tail with a
   * full set of cells is a whole row; a run killed mid-write leaves fewer.
   */
  protected override async tailIsCompleteRecord(_tail: string): Promise<boolean> {
    const rows = await records(this.path)
    const header = rows[0]
    const last = rows.at(-1)
    return header !== undefined && last !== undefined && last.length === header.length
  }

  protected override async checkExisting(mode: WriteDisposition['mode']): Promise<void> {
    const [header] = await records(this.path)
    if (header === undefined) {
      // An empty file is a valid blank target.
      await writeFile(this.path, this.head())
      return
    }
    if (mode === 'replace') {
      // A column the file has and the stream does not is reported as `extraColumns` and
      // kept, as the SQL targets keep theirs: a replace rewrites the rows, not the shape
      // of the file. Its cells are empty in the rows this load writes.
      this.extras = header.filter((h) => !this.columns.includes(h))
    }
    if (mode === 'append' && JSON.stringify(header) !== JSON.stringify(this.columns)) {
      throw new DestinationConfigError(
        `csv header mismatch: ${this.path} has [${header.join(', ')}], expected [${this.columns.join(', ')}]; use write.mode: replace (or merge) to rewrite it`,
      )
    }
  }

  override async diff(
    stream: string,
    schema: JsonSchema,
    disposition: WriteDisposition,
  ): Promise<SchemaDiff> {
    const diff = await super.diff(stream, schema, disposition)
    if (diff.createTable || !existsSync(this.path)) return diff
    const [header] = await records(this.path)
    if (header === undefined) return diff
    this.setColumns(schema)
    diff.addColumns = this.columns
      .filter((c) => !header.includes(c))
      .map((name) => ({ name, type: 'column' }))
    diff.extraColumns = header.filter((h) => !this.columns.includes(h))
    return diff
  }

  async count(): Promise<number> {
    if (!existsSync(this.path)) return 0
    return Math.max(0, (await records(this.path)).length - 1)
  }
}

export const csvDestination: DestinationEngineModule<FileTargetConfig> = {
  manifest: csvManifest,
  create: (config, ctx) => new CsvDestination(config.path, ctx),
}
