import {
  type Cursor,
  type DestinationConnector,
  ERROR_CODES,
  errorCode,
  KEY_COLUMN,
  loadPipelineConfig,
  NdjsonParseError,
  NdjsonSink,
  NdjsonTruncatedError,
  readNdjson,
  type SchemaDiff,
  type ValidationIssue,
  type WriteDisposition,
} from '@portara-io/core'
import { LoadDdlError, LoadInputError, runLoad, SchemaConflictError } from '@portara-io/load'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, rm, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pipeline as streamPipeline } from 'node:stream/promises'

import {
  destinationConfigOf,
  unknownDestinationIssue,
  writeModeIssue,
} from '../connector-config.js'
import { makeCliContext } from '../engine-context.js'
import { EXIT } from '../exit-codes.js'
import { registryFor } from '../load-engine.js'
import { emitTo, setExit } from '../output.js'
import { parseCount } from '../parse-count.js'

export interface LoadOptions {
  /** Clean NDJSON input file, or `-` for stdin. */
  in: string
  /** Default: `<in>` with `.ndjson` → `.load-failed.ndjson`; `load-failed.ndjson` when in is `-`. */
  failed?: string
  dryRun?: boolean
  maxRowErrors?: string
  workDir?: string
  verbose?: boolean
  json?: boolean
}

export interface LoadReport {
  ok: boolean
  /** The load run's own id (report only, never in the streams). */
  runId?: string
  pipeline?: string
  sourceId?: string
  in?: string
  failed?: string
  target?: { type: string; table?: string; path?: string }
  mode?: 'append' | 'merge' | 'replace'
  /** The schema diff, including the exact DDL (`statements`); present on dry-run too. */
  ddl?: SchemaDiff
  rows?: { read: number; written: number; rejected: number }
  batches?: number
  /** Pass-through of the input's end cursor. */
  cursor?: Cursor
  aborted?: boolean
  /** Present only when an abort's rollback also failed: the target may be part-written. */
  rollbackError?: string
  dryRun?: boolean
  durationMs?: number
  errors?: ValidationIssue[]
}

/** Filesystem refusals of the caller's own paths: usage/io, never exit 1. */
const IO_CODES = new Set(['EEXIST', 'EISDIR', 'ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'EROFS'])

const isIoError = (err: unknown): boolean =>
  typeof err === 'object' &&
  err !== null &&
  IO_CODES.has(String((err as NodeJS.ErrnoException).code))

export const isInvalidError = (err: unknown): boolean =>
  err instanceof LoadInputError ||
  err instanceof NdjsonParseError ||
  err instanceof NdjsonTruncatedError ||
  err instanceof SchemaConflictError ||
  err instanceof LoadDdlError ||
  errorCode(err) === ERROR_CODES.destinationConfig

/** `<in>` with a final `.ndjson` replaced by `.load-failed.ndjson`; appended when there is none. */
export function defaultLoadFailedPath(input: string): string {
  if (input === '-') return 'load-failed.ndjson'
  return (
    (input.endsWith('.ndjson') ? input.slice(0, -'.ndjson'.length) : input) + '.load-failed.ndjson'
  )
}

function formatFailure(file: string, errors: ValidationIssue[]): string {
  const lines = errors.map((e) => `  ${e.path || '/'}  ${e.message}`)
  return `✖ ${file}: ${errors.length} problem${errors.length === 1 ? '' : 's'}\n${lines.join('\n')}`
}

function formatReport(file: string, r: LoadReport): string {
  const rows = r.rows ?? { read: 0, written: 0, rejected: 0 }
  const where = r.target?.table ?? r.target?.path ?? r.target?.type
  const statements = r.ddl?.statements ?? []
  const cursor =
    r.cursor === undefined
      ? ''
      : `  cursor ${r.cursor.kind}${r.cursor.value === null ? '' : ` ${JSON.stringify(r.cursor.value)}`}`
  const head = r.aborted === true ? '✖' : '✔'
  const dry = r.dryRun === true ? ' (dry run — nothing written)' : ''
  return [
    `${head} ${file}: ${r.pipeline} load run ${r.runId}${dry}${r.aborted === true ? ' ABORTED (max row errors exceeded)' : ''}`,
    `  main  ${rows.read} read → ${rows.written} written · ${rows.rejected} rejected  ${r.batches} batches → ${r.target?.type} ${where} (${r.mode})`,
    ...(r.rollbackError === undefined
      ? []
      : [`  rollback FAILED: ${r.rollbackError} — the target may hold part of this load`]),
    ...(statements.length === 0
      ? []
      : [
          `  ddl  ${statements.length} statement${statements.length === 1 ? '' : 's'}${r.dryRun === true ? ' (not run)' : ''}`,
          ...statements.map((s) => `    ${s}`),
        ]),
    `  ${r.dryRun === true ? '' : `failed → ${r.failed}  `}${cursor.trim()}${cursor === '' ? '' : '  '}in ${r.durationMs}ms`,
  ].join('\n')
}

/**
 * `portara load <pipeline.yml> --in <ndjson|->` — record a clean stream in the
 * pipeline's `target:` (a database table or a file), resolved with the
 * pipeline's `plugins:`. Source-agnostic: the connector is never looked up.
 */
export async function loadCommand(file: string, opts: LoadOptions): Promise<void> {
  const json = opts.json ?? false
  const out = process.stdout
  const startedAt = Date.now()
  const dryRun = opts.dryRun ?? false
  const failedPath = opts.failed ?? defaultLoadFailedPath(opts.in)

  const fail = (code: number, errors: ValidationIssue[], extra: Partial<LoadReport> = {}) => {
    const report: LoadReport = { ok: false, ...extra, errors }
    emitTo(out, json, report, () => formatFailure(file, errors))
    setExit(code)
  }
  const issue = (message: string, keyword: string, path = ''): ValidationIssue => ({
    path,
    message,
    keyword,
  })

  let maxRowErrorsFlag: number | undefined
  if (opts.maxRowErrors !== undefined) {
    const parsed = parseCount(opts.maxRowErrors, '--max-row-errors', 0, 0)
    if (!parsed.ok) {
      fail(EXIT.USAGE, [parsed.issue])
      return
    }
    maxRowErrorsFlag = parsed.value
  }

  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (err) {
    fail(EXIT.USAGE, [issue(`cannot read ${file}: ${(err as Error).message}`, 'io')])
    return
  }
  const loaded = loadPipelineConfig(text, { filename: file })
  if (!loaded.ok) {
    fail(EXIT.INVALID, loaded.errors)
    return
  }
  const pipeline = loaded.value

  const target = pipeline.target
  if (target === undefined) {
    fail(EXIT.INVALID, [issue('pipeline has no target: block', 'target', '/target')])
    return
  }
  const plugins = await registryFor(pipeline, file)
  if (!plugins.ok) {
    fail(EXIT.INVALID, plugins.errors)
    return
  }
  const mod = plugins.registry.findDestination(target.type)
  if (mod === undefined) {
    fail(EXIT.INVALID, [unknownDestinationIssue(target.type, 'load cannot run without it')])
    return
  }
  const config = destinationConfigOf(mod, pipeline)
  if (!config.ok) {
    fail(EXIT.INVALID, config.errors)
    return
  }
  const modeIssue = writeModeIssue(mod, pipeline)
  if (modeIssue !== undefined) {
    fail(EXIT.INVALID, [modeIssue])
    return
  }
  const write = target.write ?? { mode: 'merge' as const }
  const disposition: WriteDisposition =
    write.mode === 'merge'
      ? { mode: 'merge', keys: write.keys === undefined ? [KEY_COLUMN] : write.keys }
      : { mode: write.mode }
  const ddl = target.ddl ?? 'managed'
  const targetReport: NonNullable<LoadReport['target']> = {
    type: target.type,
    ...(typeof config.value['table'] === 'string' ? { table: config.value['table'] } : {}),
    ...(typeof config.value['path'] === 'string' ? { path: config.value['path'] } : {}),
  }

  if (opts.in !== '-') {
    try {
      const s = await stat(opts.in)
      if (!s.isFile()) throw Object.assign(new Error('not a file'), { code: 'EISDIR' })
    } catch (err) {
      fail(EXIT.USAGE, [issue(`cannot read ${opts.in}: ${(err as Error).message}`, 'io')])
      return
    }
  }

  const paths: [string, string][] = []
  if (opts.in !== '-') paths.push(['--in', resolve(opts.in)])
  if (!dryRun) paths.push(['--failed', resolve(failedPath)])
  for (let i = 0; i < paths.length; i++) {
    for (let j = i + 1; j < paths.length; j++) {
      const a = paths[i]
      const b = paths[j]
      if (a !== undefined && b !== undefined && a[1] === b[1]) {
        fail(EXIT.USAGE, [issue(`${a[0]} and ${b[0]} must be different files`, 'io')])
        return
      }
    }
  }

  const maxRowErrors = maxRowErrorsFlag ?? pipeline.exceptions?.maxRowErrors
  const ctx = makeCliContext(pipeline, {
    ...(opts.workDir === undefined ? {} : { workDir: opts.workDir }),
    ...(opts.verbose === undefined ? {} : { verbose: opts.verbose }),
  })
  const base: Partial<LoadReport> = { runId: ctx.runId, target: targetReport }

  let staged: string | undefined
  let failedSink: NdjsonSink | undefined
  let destination: DestinationConnector | undefined
  try {
    // The loader reads its input twice (plan, then write): stdin is staged first.
    let resolvedIn = opts.in
    if (opts.in === '-') {
      staged = join(ctx.workDir, 'stage', `${ctx.runId}.ndjson`)
      try {
        await mkdir(join(ctx.workDir, 'stage'), { recursive: true })
        await streamPipeline(process.stdin, createWriteStream(staged))
      } catch (err) {
        if (isIoError(err)) {
          fail(EXIT.USAGE, [issue(`cannot stage stdin: ${(err as Error).message}`, 'io')], base)
          return
        }
        throw err
      }
      resolvedIn = staged
    }

    if (!dryRun) {
      try {
        failedSink = await NdjsonSink.open(failedPath, { now: ctx.now })
      } catch (err) {
        if (isIoError(err)) {
          fail(EXIT.USAGE, [issue(`cannot write output: ${(err as Error).message}`, 'io')], base)
          return
        }
        throw err
      }
    }

    destination = await mod.create(config.value, ctx)
    const summary = await runLoad({
      open: () => readNdjson(resolvedIn),
      destination,
      disposition,
      ddl,
      ...(failedSink === undefined ? {} : { failed: failedSink }),
      ctx,
      dryRun,
      ...(maxRowErrors === undefined ? {} : { maxRowErrors }),
    })
    const report: LoadReport = {
      ok: !summary.aborted,
      ...base,
      pipeline: pipeline.pipeline,
      ...(summary.header === undefined ? {} : { sourceId: summary.header.sourceId }),
      in: opts.in,
      ...(dryRun ? {} : { failed: failedPath }),
      mode: disposition.mode,
      ddl: summary.diff,
      rows: summary.rows,
      batches: summary.batches,
      cursor: summary.cursor,
      aborted: summary.aborted,
      ...(summary.rollbackError === undefined ? {} : { rollbackError: summary.rollbackError }),
      dryRun,
      durationMs: Date.now() - startedAt,
    }
    emitTo(out, json, report, () => formatReport(file, report))
    setExit(summary.aborted ? EXIT.ERROR : EXIT.OK)
  } catch (err) {
    const extra: Partial<LoadReport> = {
      ...base,
      ...(err instanceof LoadDdlError ? { ddl: err.diff } : {}),
    }
    if (isInvalidError(err)) {
      fail(EXIT.INVALID, [issue((err as Error).message, 'input')], extra)
    } else if (isIoError(err)) {
      fail(EXIT.USAGE, [issue((err as Error).message, 'io')], extra)
    } else {
      fail(EXIT.ERROR, [issue((err as Error).message, 'load')], extra)
    }
  } finally {
    await failedSink?.close()
    await destination?.close?.()
    if (staged !== undefined) await rm(staged, { force: true })
  }
}
