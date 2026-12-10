import type {
  DestinationConnector,
  EngineContext,
  JsonObject,
  JsonSchema,
  RowEnvelope,
  SchemaDiff,
  WriteDisposition,
  WriteResult,
} from '@portara-io/core'

import { DestinationConfigError, KEY_COLUMN } from '@portara-io/core'
import { existsSync } from 'node:fs'
import { appendFile, mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/** How far back the last record of an append target may start. */
const TAIL_WINDOW = 1 << 20

/** `length` bytes of `file` from `offset`, as UTF-8 text. */
async function readAt(file: string, offset: number, length: number): Promise<string> {
  const fh = await open(file, 'r')
  try {
    const buf = Buffer.alloc(length)
    const { bytesRead } = await fh.read(buf, 0, length, offset)
    return buf.subarray(0, bytesRead).toString('utf8')
  } finally {
    await fh.close()
  }
}

export interface FileTargetConfig {
  path: string
}

type Mode = WriteDisposition['mode']

/** At most `n` characters of `text`, for an error message. */
function excerpt(text: string, n = 80): string {
  const one = text.replaceAll(/\s+/gu, ' ').trim()
  return one.length > n ? `${one.slice(0, n)}…` : one
}

/**
 * An existing target file that cannot be read back as its own format. A run killed
 * mid-write leaves a half-written last record, which is a problem with the input the
 * load was given, not a fault inside Portara: it is reported as a config error (exit 3)
 * naming the file and where it goes wrong, never as an unclassified crash.
 */
export function unreadableTarget(
  path: string,
  what: string,
  detail: string,
): DestinationConfigError {
  return new DestinationConfigError(
    `${path} cannot be read as ${what}: ${detail}. An interrupted run can leave a ` +
      'half-written record; remove the file or load it with write.mode: replace.',
  )
}

/** The flat row every file destination stores: the key first, then the payload. */
export function flatRow(row: RowEnvelope): JsonObject {
  return { [KEY_COLUMN]: row.meta.idempotencyKey, ...row.payload }
}

/**
 * Shared commit protocol of the file targets. `append` writes straight to the target;
 * `merge` loads the whole file, upserts by `_portara_key` and swaps it in on commit;
 * `replace` is staged in `<path>.tmp-<runId>` and renamed on commit. Rollback drops
 * the temp file, so the target is never half-written.
 */
export abstract class FileDestination implements DestinationConnector {
  protected columns: string[] = [KEY_COLUMN]
  private readonly tmp: string
  private mode: Mode | undefined
  /** merge / buffered replace: rows held until commit. */
  private rows: Map<string, JsonObject> | undefined
  private tmpStarted = false
  /** prepare ran: a merge/replace target is created at commit, so diff must not report it missing. */
  private prepared = false

  constructor(
    protected readonly path: string,
    ctx: EngineContext,
  ) {
    this.tmp = `${path}.tmp-${ctx.runId}`
  }

  /** Formats whose replace cannot be streamed (one JSON array) buffer it instead. */
  protected readonly buffersReplace: boolean = false
  protected readonly allowsAppend: boolean = true

  /** Content of a valid empty target. */
  protected abstract head(): string
  /** Serialized rows, ready to append to a file that already has its head. */
  protected abstract encode(rows: JsonObject[]): string
  /** The whole file for `rows`, head included. */
  protected abstract encodeAll(rows: JsonObject[]): string
  protected abstract readRows(): Promise<JsonObject[]>
  abstract count(stream: string): Promise<number>

  /** Called by prepare for an existing file; formats may validate or adopt its layout. */
  protected checkExisting(_mode: Mode): Promise<void> {
    return Promise.resolve()
  }

  /**
   * Is `tail` — the text after the last newline of an existing append target — a
   * complete record? Reached only when the file does not end in a newline, which
   * happens both when another tool omitted the final one (complete) and when a run
   * was killed mid-write (incomplete). A format that cannot tell the two apart
   * refuses, because appending after a partial record fuses two records into one.
   */
  protected tailIsCompleteRecord(_tail: string): Promise<boolean> {
    return Promise.resolve(false)
  }

  /**
   * An append must start on a fresh line. Repairs a missing final newline when the
   * format confirms the last record is whole, and refuses the load when it is not.
   * Once this has run, every record Portara appends ends in a newline itself.
   */
  private async prepareAppendTail(): Promise<void> {
    const { size } = await stat(this.path)
    // The common case — every file Portara writes ends in a newline — costs one byte.
    if (size === 0 || (await readAt(this.path, size - 1, 1)) === '\n') return
    const window = Math.min(size, TAIL_WINDOW)
    const text = await readAt(this.path, size - window, window)
    const nl = text.lastIndexOf('\n')
    if (nl === -1 && window < size) {
      throw unreadableTarget(
        this.path,
        'an append target',
        `its last line does not end and is longer than ${String(TAIL_WINDOW)} bytes`,
      )
    }
    const tail = text.slice(nl + 1)
    if (!(await this.tailIsCompleteRecord(tail))) {
      throw unreadableTarget(
        this.path,
        'an append target',
        `its last line is not a complete record (${excerpt(tail)})`,
      )
    }
    await appendFile(this.path, '\n')
  }

  protected setColumns(schema: JsonSchema): void {
    const props = (schema as { properties?: Record<string, unknown> }).properties ?? {}
    this.columns = [KEY_COLUMN, ...Object.keys(props).filter((k) => k !== KEY_COLUMN)]
  }

  diff(_stream: string, _schema: JsonSchema, _disposition: WriteDisposition): Promise<SchemaDiff> {
    return Promise.resolve({
      createTable: !existsSync(this.path) && !this.prepared,
      addColumns: [],
      alterColumns: [],
      extraColumns: [],
      statements: [],
    })
  }

  async prepare(_stream: string, schema: JsonSchema, disposition: WriteDisposition): Promise<void> {
    this.guard(disposition)
    this.setColumns(schema)
    this.mode = disposition.mode
    await mkdir(dirname(this.path), { recursive: true })
    this.prepared = true
    if (existsSync(this.path)) {
      if (disposition.mode === 'append') await this.prepareAppendTail()
      await this.checkExisting(disposition.mode)
      // A merge reads the target back; do it now, so an unreadable file stops the load
      // before a row is processed. held() caches, so the batches do not read it again.
      if (disposition.mode === 'merge') await this.held('merge')
    } else if (disposition.mode === 'append') {
      // merge / replace leave the target untouched until commit (a rollback leaves no file).
      await writeFile(this.path, this.head())
    }
  }

  /** Reject rows this format cannot store without loss; default accepts everything. */
  protected validate(_rows: JsonObject[]): void {
    return
  }

  async writeBatch(
    _stream: string,
    rows: RowEnvelope[],
    disposition: WriteDisposition,
  ): Promise<WriteResult> {
    this.guard(disposition)
    this.mode = disposition.mode
    const flat = rows.map(flatRow)
    if (disposition.mode === 'append') {
      this.validate(flat)
      await this.appendTo(this.path, flat, true)
    } else if (disposition.mode === 'merge' || this.buffersReplace) {
      const held = await this.held(disposition.mode)
      this.validate(flat)
      for (const r of flat) held.set(String(r[KEY_COLUMN]), r)
    } else {
      this.validate(flat)
      await this.appendTo(this.tmp, flat, false)
    }
    return { written: rows.length, failed: [] }
  }

  async finish(outcome: 'commit' | 'rollback'): Promise<void> {
    const mode = this.mode
    try {
      if (outcome === 'commit' && mode !== undefined && mode !== 'append') {
        if (mode === 'merge' || this.buffersReplace) {
          const held = await this.held(mode)
          await writeFile(this.tmp, this.encodeAll([...held.values()]))
        } else if (!this.tmpStarted) {
          await mkdir(dirname(this.path), { recursive: true })
          await writeFile(this.tmp, this.head())
        }
        await rename(this.tmp, this.path)
      }
    } finally {
      await rm(this.tmp, { force: true })
      this.rows = undefined
      this.tmpStarted = false
      this.mode = undefined
      this.prepared = false
    }
  }

  private guard(disposition: WriteDisposition): void {
    if (disposition.mode === 'append' && !this.allowsAppend) {
      throw new DestinationConfigError(
        'this file target does not support append; use merge or replace',
      )
    }
    if (
      disposition.mode === 'merge' &&
      !(disposition.keys.length === 1 && disposition.keys[0] === KEY_COLUMN)
    ) {
      throw new DestinationConfigError(
        `file targets merge on ${KEY_COLUMN} only; set keys: [${KEY_COLUMN}] or omit keys`,
      )
    }
  }

  private async held(mode: Mode): Promise<Map<string, JsonObject>> {
    if (this.rows) return this.rows
    const rows = new Map<string, JsonObject>()
    if (mode === 'merge' && existsSync(this.path)) {
      for (const r of await this.readRows()) {
        const key = r[KEY_COLUMN]
        if (typeof key !== 'string') {
          throw new DestinationConfigError(`existing file has a row without a ${KEY_COLUMN}`)
        }
        rows.set(key, r)
      }
    }
    this.rows = rows
    return rows
  }

  private async appendTo(file: string, rows: JsonObject[], target: boolean): Promise<void> {
    await mkdir(dirname(file), { recursive: true })
    if (!target && !this.tmpStarted) {
      await writeFile(file, this.head())
      this.tmpStarted = true
    } else if (target && (!existsSync(file) || (await stat(file)).size === 0)) {
      await writeFile(file, this.head())
    }
    if (rows.length > 0) await appendFile(file, this.encode(rows))
  }

  protected text(): Promise<string> {
    return existsSync(this.path) ? readFile(this.path, 'utf8') : Promise.resolve('')
  }
}
