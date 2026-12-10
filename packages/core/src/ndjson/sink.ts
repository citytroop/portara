import { type FileHandle, mkdir, open } from 'node:fs/promises'
import { dirname } from 'node:path'

import type { Cursor } from '../types/cursor.js'
import type { EngineContext, SourceEngine } from '../types/engine.js'
import type { RowEnvelope } from '../types/row.js'
import type { SourceBatch, StreamDescriptor } from '../types/stream.js'
import type { RowFailure } from '../types/transform.js'

import { canonicalize } from '../canonical.js'
import { NO_CURSOR } from '../types/cursor.js'
import {
  type BatchRecord,
  type EndRecord,
  type FailedRecord,
  type HeaderRecord,
  NDJSON_FORMAT,
  NDJSON_FORMAT_VERSION,
  type NdjsonRecord,
  type RowRecord,
} from './records.js'

export interface CheckpointInput {
  batchId: string
  seq: number
  streamId: string
  cursor: Cursor
}

export interface HeaderInput {
  runId: string
  sourceId: string
  stream: StreamDescriptor
  startedAt?: string
}

/**
 * Writes the Portara NDJSON format. Every line is a canonicalized JSON object
 * terminated by `\n`, written with a single write call, so a crash leaves at
 * most one partial trailing line (which the reader detects).
 */
export class NdjsonSink {
  private rows = 0
  private failed = 0
  private pendingRows = 0
  private pendingFailed = 0
  private batches = 0
  private lastCursor: Cursor = NO_CURSOR
  private closed = false

  private constructor(
    private readonly handle: FileHandle | undefined,
    private readonly writeLine: (line: string) => Promise<void>,
    private readonly now: () => Date,
  ) {}

  /** Open (create/truncate) a file, creating parent directories. */
  static async open(path: string, opts: { now?: () => Date } = {}): Promise<NdjsonSink> {
    await mkdir(dirname(path), { recursive: true })
    const handle = await open(path, 'w')
    return new NdjsonSink(
      handle,
      async (line) => {
        await handle.write(line, null, 'utf8')
      },
      opts.now ?? (() => new Date()),
    )
  }

  /** Write through any line consumer (stdout, an in-memory array, a socket). */
  static toWriter(
    writeLine: (line: string) => void | Promise<void>,
    opts: { now?: () => Date } = {},
  ): NdjsonSink {
    return new NdjsonSink(
      undefined,
      async (line) => {
        await writeLine(line)
      },
      opts.now ?? (() => new Date()),
    )
  }

  async header(input: HeaderInput): Promise<HeaderRecord> {
    const rec: HeaderRecord = {
      type: 'header',
      format: NDJSON_FORMAT,
      formatVersion: NDJSON_FORMAT_VERSION,
      runId: input.runId,
      sourceId: input.sourceId,
      stream: input.stream,
      startedAt: input.startedAt ?? this.now().toISOString(),
    }
    await this.record(rec)
    return rec
  }

  /** Writes one row line; it is durable only once a checkpoint follows. */
  async row(row: RowEnvelope): Promise<RowRecord> {
    const rec: RowRecord = { type: 'row', row }
    await this.record(rec)
    this.pendingRows += 1
    return rec
  }

  /** Writes one failed line; it is durable only once a checkpoint follows. */
  async failure(failure: RowFailure): Promise<FailedRecord> {
    const rec: FailedRecord = { type: 'failed', failure }
    await this.record(rec)
    this.pendingFailed += 1
    return rec
  }

  /** Writes the batch line for the row/failed lines written since the last one. */
  async checkpoint(info: CheckpointInput): Promise<BatchRecord> {
    const rec: BatchRecord = {
      type: 'batch',
      batchId: info.batchId,
      seq: info.seq,
      streamId: info.streamId,
      rowCount: this.pendingRows,
      ...(this.pendingFailed > 0 ? { failed: this.pendingFailed } : {}),
      cursor: info.cursor,
    }
    await this.record(rec)
    this.rows += this.pendingRows
    this.failed += this.pendingFailed
    this.pendingRows = 0
    this.pendingFailed = 0
    this.batches += 1
    this.lastCursor = info.cursor
    return rec
  }

  /** Writes the batch's rows, then the batch line carrying its cursor. */
  async batch(batch: SourceBatch): Promise<BatchRecord> {
    for (const row of batch.rows) await this.row(row)
    return this.checkpoint({
      batchId: batch.batchId,
      seq: batch.seq,
      streamId: batch.streamId,
      cursor: batch.cursor,
    })
  }

  /** Writes the end line and closes the file. */
  async end(opts: { finishedAt?: string } = {}): Promise<EndRecord> {
    const rec: EndRecord = {
      type: 'end',
      rows: this.rows,
      batches: this.batches,
      ...(this.failed > 0 ? { failed: this.failed } : {}),
      cursor: this.lastCursor,
      finishedAt: opts.finishedAt ?? this.now().toISOString(),
    }
    await this.record(rec)
    await this.close()
    return rec
  }

  /** Close without an end record (simulates an interrupted run; used by tests). */
  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    await this.handle?.close()
  }

  private async record(rec: NdjsonRecord): Promise<void> {
    if (this.closed) throw new Error('NdjsonSink is closed')
    await this.writeLine(JSON.stringify(canonicalize(rec)) + '\n')
  }
}

export interface WriteSourceOptions {
  cursor?: Cursor
  /** Called after each batch is durably written; lets a caller checkpoint cursors. */
  onBatch?: (batch: BatchRecord) => void | Promise<void>
}

/**
 * The `--out <file.ndjson>` helper: drain one stream of an engine into a file.
 * This is how an engine is exercised with no database and no state machine.
 */
export async function writeSourceToNdjson(
  engine: SourceEngine,
  stream: StreamDescriptor,
  ctx: EngineContext,
  path: string,
  opts: WriteSourceOptions = {},
): Promise<EndRecord> {
  const sink = await NdjsonSink.open(path, { now: ctx.now })
  try {
    await sink.header({ runId: ctx.runId, sourceId: ctx.sourceId, stream })
    for await (const batch of engine.read(stream, opts.cursor)) {
      const rec = await sink.batch(batch)
      await opts.onBatch?.(rec)
    }
    return await sink.end()
  } finally {
    await sink.close()
  }
}
