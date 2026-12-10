import {
  type Cursor,
  type EndRecord,
  type EngineContext,
  NdjsonSink,
  type SourceEngine,
  type StreamDescriptor,
  type ValidationIssue,
  writeSourceToNdjson,
} from '@portara-io/core'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { makeCliContext } from '../engine-context.js'
import { classifyEngineError } from '../engine-errors.js'
import { EXIT } from '../exit-codes.js'
import { loadEngine } from '../load-engine.js'
import { emitTo, setExit } from '../output.js'

/** Cache modes `--cache` may override the connector's own with. */
const CACHE_MODES = ['read-through', 'replay', 'record', 'off']

export interface ExtractOptions {
  /** File path, directory, or `-` for stdout. */
  out: string
  /** Stream names to extract; every discovered stream when empty. */
  stream?: string[]
  cursorFile?: string
  cache?: string
  since?: string
  workDir?: string
  verbose?: boolean
  json?: boolean
}

export interface ExtractStreamReport {
  name: string
  /** Where the NDJSON went: a file path, or `-` for stdout. */
  out: string
  rows: number
  batches: number
  cursor: Cursor
}

export interface ExtractReport {
  ok: boolean
  runId?: string
  pipeline?: string
  sourceId?: string
  type?: string
  streams?: ExtractStreamReport[]
  /** `--since`: the raw option and the window start it resolved to. */
  window?: { since: string; from: string }
  cache?: EngineStats['cache']
  rateLimit?: EngineStats['rateLimit']
  /** File engines: files matched/read/skipped and rows emitted/empty/rejected (M2); `skipped` for fixed-length files (M2.5). */
  files?: EngineStats['files']
  rows?: EngineStats['rows']
  /** PDF: pages read, and pages without the header line (M2.5). */
  pages?: EngineStats['pages']
  /** File engines with onError: reject — where the rejected rows went. */
  rejectsPath?: string
  durationMs?: number
  errors?: ValidationIssue[]
  /** How to fix an `auth` failure, straight from the engine. */
  instructions?: string
}

/** The optional counters an engine may expose; not part of the core contract, so feature-detected. */
interface EngineStats {
  cache: { hits: number; misses: number; writes: number }
  rateLimit: { usage: Record<string, number> }
  files?: { matched: number; read: number; skipped: number; withRejects: number }
  rows?: { emitted: number; empty: number; rejected: number; skipped?: number }
  pages?: { read: number; withoutHeader: number }
  rejectsPath?: string
}

const zeroStats = (): EngineStats => ({
  cache: { hits: 0, misses: 0, writes: 0 },
  rateLimit: { usage: {} },
})

/** Whatever counters the engine exposes, over the REST zeroes so the report's shape never shrinks. */
function statsOf(engine: SourceEngine): EngineStats {
  const stats = (engine as { stats?: () => Partial<EngineStats> }).stats
  return typeof stats === 'function' ? { ...zeroStats(), ...stats.call(engine) } : zeroStats()
}

const isEnoent = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && (err as NodeJS.ErrnoException).code === 'ENOENT'

/** Filesystem refusals of the caller's own `--out` path: usage/io, never exit 1. */
const IO_CODES = new Set(['EISDIR', 'ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'EROFS'])

const isIoError = (err: unknown): boolean =>
  typeof err === 'object' &&
  err !== null &&
  IO_CODES.has(String((err as NodeJS.ErrnoException).code))

const isCursor = (v: unknown): v is Cursor =>
  typeof v === 'object' && v !== null && typeof (v as Cursor).kind === 'string' && 'value' in v

/** `{ [stream]: Cursor }`. A file that is not that fails the run rather than resuming from nothing. */
function parseCursors(text: string, path: string): Record<string, Cursor> {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (err) {
    throw new Error(`cursor file ${path} is not valid JSON: ${(err as Error).message}`, {
      cause: err,
    })
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`cursor file ${path} must be a JSON object of { stream: cursor }`)
  }
  const out: Record<string, Cursor> = {}
  for (const [name, cursor] of Object.entries(parsed)) {
    if (!isCursor(cursor)) {
      throw new Error(`cursor file ${path}: "${name}" is not a { kind, value } cursor`)
    }
    out[name] = cursor
  }
  return out
}

async function writeCursors(path: string, cursors: Record<string, Cursor>): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, JSON.stringify(cursors, null, 2) + '\n')
}

/** `--out -`: the same header/row/batch/end block a file gets, on stdout. */
async function writeSourceToStdout(
  engine: SourceEngine,
  stream: StreamDescriptor,
  ctx: EngineContext,
  cursor?: Cursor,
): Promise<EndRecord> {
  // The callback form of write() resolves once the line is flushed, so a slow
  // consumer applies backpressure instead of filling memory.
  const sink = NdjsonSink.toWriter(
    (line) =>
      new Promise<void>((resolve, reject) => {
        process.stdout.write(line, (err) => (err ? reject(err) : resolve()))
      }),
    { now: ctx.now },
  )
  try {
    await sink.header({ runId: ctx.runId, sourceId: ctx.sourceId, stream })
    for await (const batch of engine.read(stream, cursor)) await sink.batch(batch)
    return await sink.end()
  } finally {
    await sink.close()
  }
}

function formatFailure(file: string, errors: ValidationIssue[], instructions?: string): string {
  const lines = errors.map((e) => `  ${e.path || '/'}  ${e.message}`)
  const tail = instructions === undefined ? '' : `\n  → ${instructions}`
  return `✖ ${file}: ${errors.length} problem${errors.length === 1 ? '' : 's'}\n${lines.join('\n')}${tail}`
}

function formatReport(file: string, report: ExtractReport): string {
  const streams = report.streams ?? []
  const lines = streams.map(
    (s) =>
      `  ${s.name}  ${s.rows} rows  ${s.batches} batches → ${s.out}  cursor ${s.cursor.kind}${
        s.cursor.value === null ? '' : ` ${JSON.stringify(s.cursor.value)}`
      }`,
  )
  const rows = streams.reduce((n, s) => n + s.rows, 0)
  const batches = streams.reduce((n, s) => n + s.batches, 0)
  const cache = report.cache ?? zeroStats().cache
  const fileCounters = (
    files: NonNullable<ExtractReport['files']>,
    fileRows: NonNullable<ExtractReport['rows']>,
  ): string =>
    `files ${files.matched} matched / ${files.read} read / ${files.skipped} skipped · rows ${fileRows.emitted} emitted / ${fileRows.rejected} rejected` +
    (fileRows.skipped === undefined ? '' : ` / ${fileRows.skipped} skipped`) +
    (report.pages === undefined
      ? ''
      : ` · pages ${report.pages.read} read / ${report.pages.withoutHeader} without the header`)
  const counters =
    report.files !== undefined && report.rows !== undefined
      ? fileCounters(report.files, report.rows)
      : `cache ${cache.hits} hits / ${cache.misses} misses / ${cache.writes} writes`
  const rejects = report.rejectsPath === undefined ? '' : `\n  rejects → ${report.rejectsPath}`
  return [
    `✔ ${file}: ${report.sourceId} (${report.type}) run ${report.runId}`,
    ...(report.window === undefined
      ? []
      : [`  window from ${report.window.from} (--since ${report.window.since})`]),
    ...lines,
    `  total  ${rows} rows  ${batches} batches in ${report.durationMs}ms  ${counters}${rejects}`,
  ].join('\n')
}

/** Whether the engine's configSchema declares `incremental.start`; anything missing means no. */
function declaresWindowStart(schema: unknown): boolean {
  let node: unknown = schema
  for (const key of ['incremental', 'start']) {
    if (typeof node !== 'object' || node === null) return false
    const props = (node as { properties?: unknown }).properties
    if (typeof props !== 'object' || props === null) return false
    node = (props as Record<string, unknown>)[key]
  }
  return typeof node === 'object' && node !== null
}

const SINCE_FORMS = '--since: expected YYYY-MM-DD, an ISO date-time, or <N>d'

/**
 * Resolve `--since`: `<N>d` is today (UTC) minus N days as YYYY-MM-DD; an ISO
 * date or date-time is returned unchanged; anything else throws.
 */
export function parseSince(value: string, now: Date): string {
  const days = /^(\d+)d$/.exec(value)
  if (days?.[1] !== undefined) {
    return new Date(now.getTime() - Number(days[1]) * 86_400_000).toISOString().slice(0, 10)
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(value) || /^\d{4}-\d{2}-\d{2}T/.test(value)) {
    const ms = Date.parse(value)
    if (!Number.isNaN(ms)) {
      const today = now.toISOString().slice(0, 10)
      const day = value.length === 10 ? value : new Date(ms).toISOString().slice(0, 10)
      if (day > today) throw new Error(`--since: ${value} is after today (${today} UTC)`)
      return value
    }
  }
  throw new Error(SINCE_FORMS)
}

/**
 * The first selected `rest`-style stream whose own `window.start` would win over
 * `--since` (the planner prefers the stream's start), or undefined. Streams are
 * selected by `--stream`, or all of them when none is given.
 */
function streamWithWindowStart(
  config: Record<string, unknown>,
  selected: readonly string[],
): string | undefined {
  const streams = config['streams']
  if (!Array.isArray(streams)) return undefined
  for (const s of streams as unknown[]) {
    if (typeof s !== 'object' || s === null) continue
    const { name, window } = s as { name?: unknown; window?: unknown }
    if (typeof name !== 'string') continue
    if (selected.length > 0 && !selected.includes(name)) continue
    if (typeof window === 'object' && window !== null && 'start' in window) {
      if ((window as { start?: unknown }).start !== undefined) return name
    }
  }
  return undefined
}

/**
 * `portara extract <pipeline.yml> --out <file|dir|->` — drive one source engine
 * and write its streams as NDJSON, with no state machine and no destination.
 */
export async function extractCommand(file: string, opts: ExtractOptions): Promise<void> {
  const json = opts.json ?? false
  // With NDJSON on stdout the report would corrupt it; it goes to stderr instead,
  // and there it is one line, like the `--verbose` log lines it shares the stream
  // with: a caller reads the report off the last line.
  const toStderr = opts.out === '-'
  const out = toStderr ? process.stderr : process.stdout
  const emitOpts = { compact: toStderr }
  const startedAt = Date.now()

  const fail = (
    code: number,
    errors: ValidationIssue[],
    extra: { instructions?: string; runId?: string } = {},
  ): void => {
    const report: ExtractReport = {
      ok: false,
      ...(extra.runId === undefined ? {} : { runId: extra.runId }),
      errors,
      ...(extra.instructions === undefined ? {} : { instructions: extra.instructions }),
    }
    emitTo(out, json, report, () => formatFailure(file, errors, extra.instructions), emitOpts)
    setExit(code)
  }

  if (opts.cache !== undefined && !CACHE_MODES.includes(opts.cache)) {
    fail(EXIT.USAGE, [
      {
        path: '',
        message: `--cache: unknown mode "${opts.cache}" (expected ${CACHE_MODES.join(' | ')})`,
        keyword: 'usage',
      },
    ])
    return
  }

  let sinceFrom: string | undefined
  if (opts.since !== undefined) {
    try {
      sinceFrom = parseSince(opts.since, new Date())
    } catch (err) {
      fail(EXIT.USAGE, [{ path: '', message: (err as Error).message, keyword: 'usage' }])
      return
    }
  }

  const loaded = await loadEngine(file)
  if (!loaded.ok) {
    fail(loaded.code, loaded.errors)
    return
  }
  const { pipeline, mod, config } = loaded
  if (opts.cache !== undefined && mod.manifest.capabilities.rawResponseCache !== true) {
    fail(EXIT.USAGE, [
      {
        path: '',
        message: `--cache: ${pipeline.source.type} has no response cache`,
        keyword: 'usage',
      },
    ])
    return
  }
  if (opts.cache !== undefined) {
    const cache = config['cache']
    config['cache'] = {
      ...(typeof cache === 'object' && cache !== null && !Array.isArray(cache) ? cache : {}),
      mode: opts.cache,
    }
  }

  if (sinceFrom !== undefined && !declaresWindowStart(mod.manifest.configSchema)) {
    fail(EXIT.USAGE, [
      {
        path: '',
        message: `--since: ${pipeline.source.type} has no window start (only API sources with an incremental window support backfills)`,
        keyword: 'usage',
      },
    ])
    return
  }
  const pinned =
    sinceFrom === undefined ? undefined : streamWithWindowStart(config, opts.stream ?? [])
  if (pinned !== undefined) {
    fail(EXIT.USAGE, [
      {
        path: '',
        message: `--since: stream ${pinned} fixes its own window start (window.start); remove it from the stream to backfill with --since`,
        keyword: 'usage',
      },
    ])
    return
  }
  if (sinceFrom !== undefined) {
    const incremental = config['incremental']
    config['incremental'] = {
      ...(typeof incremental === 'object' && incremental !== null && !Array.isArray(incremental)
        ? incremental
        : {}),
      start: sinceFrom,
    }
  }

  let cursors: Record<string, Cursor> = {}
  if (opts.cursorFile !== undefined) {
    try {
      cursors = parseCursors(await readFile(opts.cursorFile, 'utf8'), opts.cursorFile)
    } catch (err) {
      if (!isEnoent(err)) {
        fail(EXIT.USAGE, [{ path: '', message: (err as Error).message, keyword: 'io' }])
        return
      }
    }
  }

  const ctx = makeCliContext(pipeline, {
    ...(opts.workDir === undefined ? {} : { workDir: opts.workDir }),
    ...(opts.verbose === undefined ? {} : { verbose: opts.verbose }),
  })

  let engine: SourceEngine | undefined
  try {
    let discovered: StreamDescriptor[]
    try {
      engine = await mod.create(config, ctx)
      discovered = await engine.discover()
    } catch (err) {
      const { code, issue, instructions } = classifyEngineError(err)
      fail(code, [issue], {
        runId: ctx.runId,
        ...(instructions === undefined ? {} : { instructions }),
      })
      return
    }

    // Repeatable --stream, in the order given, once each: a caller that asks
    // for `b` then `a` gets its streams blocked in that order.
    const wanted = [...new Set(opts.stream ?? [])]
    const available = discovered.map((s) => s.name).join(', ')
    const missing = wanted.filter((name) => !discovered.some((s) => s.name === name))
    if (missing.length > 0) {
      fail(
        EXIT.USAGE,
        [
          {
            path: '',
            message: `--stream: no stream ${missing.map((m) => `"${m}"`).join(', ')} in ${pipeline.source.type}:${pipeline.source.id} (available: ${available})`,
            keyword: 'usage',
          },
        ],
        { runId: ctx.runId },
      )
      return
    }
    const selected =
      wanted.length > 0
        ? wanted.map((name) => discovered.find((s) => s.name === name) as StreamDescriptor)
        : discovered
    if (selected.length === 0) {
      fail(
        EXIT.USAGE,
        [{ path: '', message: 'the connector discovered no streams', keyword: 'usage' }],
        { runId: ctx.runId },
      )
      return
    }

    // One stream writes the path given; several write `<dir>/<stream>.ndjson`.
    const toStdout = opts.out === '-'
    if (!toStdout && selected.length === 1) {
      // Opening a directory as a file is an EISDIR crash three layers down;
      // say what the caller got wrong instead, as a usage/io failure.
      const target = await stat(opts.out).catch(() => undefined)
      if (target?.isDirectory() === true) {
        fail(
          EXIT.USAGE,
          [
            {
              path: '',
              message: `--out must be a file path when one stream is selected; got a directory: ${opts.out}`,
              keyword: 'io',
            },
          ],
          { runId: ctx.runId },
        )
        return
      }
    }
    if (!toStdout && selected.length > 1) {
      try {
        await mkdir(opts.out, { recursive: true })
      } catch (err) {
        fail(
          EXIT.USAGE,
          [
            {
              path: '',
              message: `cannot create output directory ${opts.out}: ${(err as Error).message}`,
              keyword: 'io',
            },
          ],
          { runId: ctx.runId },
        )
        return
      }
    }
    const jobs = selected.map((stream) => ({
      stream,
      out: toStdout
        ? '-'
        : selected.length === 1
          ? opts.out
          : join(opts.out, `${stream.name}.ndjson`),
    }))

    const streams: ExtractStreamReport[] = []
    for (const job of jobs) {
      // `--since` replaces the resume point; the file is still read and rewritten.
      const resume = sinceFrom === undefined ? cursors[job.stream.name] : undefined
      let end: EndRecord
      try {
        end = toStdout
          ? await writeSourceToStdout(engine, job.stream, ctx, resume)
          : await writeSourceToNdjson(
              engine,
              job.stream,
              ctx,
              job.out,
              resume === undefined ? {} : { cursor: resume },
            )
      } catch (err) {
        // A sink that cannot be opened is the caller's path, not an engine bug.
        if (isIoError(err)) {
          fail(
            EXIT.USAGE,
            [
              {
                path: '',
                message: `cannot write ${job.out}: ${(err as Error).message}`,
                keyword: 'io',
              },
            ],
            { runId: ctx.runId },
          )
          return
        }
        const { code, issue, instructions } = classifyEngineError(err)
        fail(code, [issue], {
          runId: ctx.runId,
          ...(instructions === undefined ? {} : { instructions }),
        })
        return
      }
      streams.push({
        name: job.stream.name,
        out: job.out,
        rows: end.rows,
        batches: end.batches,
        cursor: end.cursor,
      })
      // `--verbose` only: progress as it happens, since the report lands at the end.
      ctx.logger.info('stream extracted', {
        stream: job.stream.name,
        rows: end.rows,
        batches: end.batches,
        out: job.out,
      })
      if (opts.cursorFile !== undefined) {
        // A backfill that read nothing ends with a `none` cursor; keep the good entry.
        if (!(sinceFrom !== undefined && end.cursor.kind === 'none')) {
          cursors[job.stream.name] = end.cursor
        }
        try {
          await writeCursors(opts.cursorFile, cursors)
        } catch (err) {
          fail(
            EXIT.USAGE,
            [
              {
                path: '',
                message: `cannot write cursor file ${opts.cursorFile}: ${(err as Error).message}`,
                keyword: 'io',
              },
            ],
            { runId: ctx.runId },
          )
          return
        }
      }
    }

    const stats = statsOf(engine)
    const report: ExtractReport = {
      ok: true,
      runId: ctx.runId,
      pipeline: pipeline.pipeline,
      sourceId: pipeline.source.id,
      type: pipeline.source.type,
      streams,
      ...(opts.since === undefined || sinceFrom === undefined
        ? {}
        : { window: { since: opts.since, from: sinceFrom } }),
      cache: stats.cache,
      rateLimit: stats.rateLimit,
      ...(stats.files === undefined ? {} : { files: stats.files }),
      ...(stats.rows === undefined ? {} : { rows: stats.rows }),
      ...(stats.pages === undefined ? {} : { pages: stats.pages }),
      ...(stats.rejectsPath === undefined ? {} : { rejectsPath: stats.rejectsPath }),
      durationMs: Date.now() - startedAt,
    }
    emitTo(out, json, report, () => formatReport(file, report), emitOpts)
    setExit(EXIT.OK)
  } finally {
    await engine?.close?.()
  }
}
