import {
  type Cursor,
  loadPipelineConfig,
  NdjsonParseError,
  NdjsonSink,
  NdjsonTruncatedError,
  readNdjson,
  readNdjsonLines,
  type ValidationIssue,
} from '@portara-io/core'
import { FixtureProvider, type LlmRunReport } from '@portara-io/llm'
import { compileTransforms, runTransform, TransformInputError } from '@portara-io/transform'
import { readFile, stat } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

import { makeCliContext } from '../engine-context.js'
import { classifyEngineError } from '../engine-errors.js'
import { EXIT } from '../exit-codes.js'
import { emitTo, setExit } from '../output.js'
import { parseCount } from '../parse-count.js'

export interface TransformOptions {
  /** Input NDJSON file, or `-` for stdin. */
  in: string
  /** Clean NDJSON output file, or `-` for stdout. */
  out: string
  /** Default: `<out>` with `.ndjson` → `.failed.ndjson`; `failed.ndjson` when out is `-`. */
  failed?: string
  maxRowErrors?: string
  workDir?: string
  verbose?: boolean
  json?: boolean
}

export interface TransformStepReport {
  id: string
  kind: string
  in: number
  ok: number
  failed: number
  dropped: number
}

export interface TransformReport {
  ok: boolean
  /** The transform run's own id (report only, never in the streams). */
  runId?: string
  pipeline?: string
  sourceId?: string
  in?: string
  out?: string
  failed?: string
  rows?: { read: number; ok: number; failed: number; dropped: number }
  batches?: number
  steps?: TransformStepReport[]
  /** The llm-classify steps' figures, summed; present only when a step reported. */
  llm?: LlmRunReport
  /** Pass-through of the input's end cursor. */
  cursor?: Cursor
  aborted?: boolean
  durationMs?: number
  errors?: ValidationIssue[]
  /** How to fix an `auth` failure, straight from the engine. */
  instructions?: string
}

/** Filesystem refusals of the caller's own paths: usage/io, never exit 1. */
const IO_CODES = new Set(['EEXIST', 'EISDIR', 'ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'EROFS'])

const isIoError = (err: unknown): boolean =>
  typeof err === 'object' &&
  err !== null &&
  IO_CODES.has(String((err as NodeJS.ErrnoException).code))

const isInputFormatError = (err: unknown): boolean =>
  err instanceof TransformInputError ||
  err instanceof NdjsonParseError ||
  err instanceof NdjsonTruncatedError

/** `<out>` with a final `.ndjson` replaced by `.failed.ndjson`; appended when there is none. */
export function defaultFailedPath(out: string): string {
  if (out === '-') return 'failed.ndjson'
  return (out.endsWith('.ndjson') ? out.slice(0, -'.ndjson'.length) : out) + '.failed.ndjson'
}

function formatFailure(file: string, errors: ValidationIssue[], instructions?: string): string {
  const lines = errors.map((e) => `  ${e.path || '/'}  ${e.message}`)
  const tail = instructions === undefined ? '' : `\n  → ${instructions}`
  return `✖ ${file}: ${errors.length} problem${errors.length === 1 ? '' : 's'}\n${lines.join('\n')}${tail}`
}

function formatLlm(llm: LlmRunReport): string[] {
  const usd = llm.estimatedUsd === null ? 'n/a' : String(llm.estimatedUsd)
  return [
    `  llm  ${llm.calls} calls · ${llm.cacheHits} cached · ${llm.sent} sent · ${llm.unclassified} unclassified · ~$${usd}`,
    ...(llm.failedCalls > 0
      ? [`  llm  ${llm.failedCalls} calls failed: those rows are marked unclassified`]
      : []),
  ]
}

function formatReport(file: string, r: TransformReport): string {
  const rows = r.rows ?? { read: 0, ok: 0, failed: 0, dropped: 0 }
  const steps = (r.steps ?? [])
    .map((s, i) => {
      const tail =
        s.failed === 0 && s.dropped === 0
          ? '0'
          : [s.failed > 0 ? `${s.failed} failed` : '', s.dropped > 0 ? `${s.dropped} dropped` : '']
              .filter((x) => x !== '')
              .join(' ')
      return `${i}:${s.kind} ${tail}`
    })
    .join(' · ')
  const cursor =
    r.cursor === undefined
      ? ''
      : `  cursor ${r.cursor.kind}${r.cursor.value === null ? '' : ` ${JSON.stringify(r.cursor.value)}`}`
  const head = r.aborted === true ? '✖' : '✔'
  return [
    `${head} ${file}: ${r.pipeline} transform run ${r.runId}${r.aborted === true ? ' ABORTED (max row errors exceeded; no end records written)' : ''}`,
    `  main  ${rows.read} read → ${rows.ok} ok · ${rows.failed} failed · ${rows.dropped} dropped  ${r.batches} batches → ${r.out}`,
    ...(steps === '' ? [] : [`  steps  ${steps}`]),
    ...(r.llm === undefined ? [] : formatLlm(r.llm)),
    `  failed → ${r.failed}${cursor}  in ${r.durationMs}ms`,
  ].join('\n')
}

/**
 * `portara transform <pipeline.yml> --in <ndjson|-> --out <ndjson|->` — apply the
 * pipeline's `transforms:` block to an extracted stream. Source-agnostic: the
 * connector is never looked up.
 */
export async function transformCommand(file: string, opts: TransformOptions): Promise<void> {
  const json = opts.json ?? false
  // NDJSON on stdout must stay clean: the report moves to stderr, one line.
  const toStdout = opts.out === '-'
  const out = toStdout ? process.stderr : process.stdout
  const emitOpts = { compact: toStdout }
  const startedAt = Date.now()
  const failedPath = opts.failed ?? defaultFailedPath(opts.out)

  const fail = (code: number, errors: ValidationIssue[], extra: Partial<TransformReport> = {}) => {
    const report: TransformReport = { ok: false, ...extra, errors }
    emitTo(out, json, report, () => formatFailure(file, errors, extra.instructions), emitOpts)
    setExit(code)
  }
  const issue = (message: string, keyword: string): ValidationIssue => ({
    path: '',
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

  // The one place the environment picks the provider: a recorded-answers file
  // replaces the Anthropic API (tests, verify scripts). Nothing below reads it.
  const fixturePath = process.env['PORTARA_LLM_FIXTURE']
  let fixtureProvider: FixtureProvider | undefined
  if (fixturePath !== undefined && fixturePath !== '') {
    try {
      fixtureProvider = await FixtureProvider.fromFile(resolve(fixturePath))
    } catch (err) {
      const { code, issue: found } = classifyEngineError(err)
      fail(code, [found])
      return
    }
  }

  const compiled = await compileTransforms(pipeline.transforms ?? [], {
    baseDir: dirname(resolve(file)),
    ...(fixtureProvider === undefined ? {} : { llm: { provider: fixtureProvider } }),
  })
  if (!compiled.ok) {
    fail(EXIT.INVALID, compiled.errors)
    return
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
  if (opts.out !== '-') paths.push(['--out', resolve(opts.out)])
  paths.push(['--failed', resolve(failedPath)])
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

  let outSink: NdjsonSink | undefined
  let failedSink: NdjsonSink | undefined
  try {
    try {
      outSink = toStdout
        ? NdjsonSink.toWriter(
            (line) =>
              // The callback form resolves once flushed: backpressure, not memory growth.
              new Promise<void>((resolveWrite, reject) => {
                process.stdout.write(line, (err) => (err ? reject(err) : resolveWrite()))
              }),
            { now: ctx.now },
          )
        : await NdjsonSink.open(opts.out, { now: ctx.now })
      failedSink = await NdjsonSink.open(failedPath, { now: ctx.now })
    } catch (err) {
      if (isIoError(err)) {
        fail(EXIT.USAGE, [issue(`cannot write output: ${(err as Error).message}`, 'io')], {
          runId: ctx.runId,
        })
        return
      }
      throw err
    }

    const records = opts.in === '-' ? readNdjsonLines(process.stdin, 'stdin') : readNdjson(opts.in)
    const summary = await runTransform({
      records,
      out: outSink,
      failed: failedSink,
      pipeline: compiled.pipeline,
      ctx,
      ...(maxRowErrors === undefined ? {} : { maxRowErrors }),
    })
    const report: TransformReport = {
      ok: !summary.aborted,
      runId: ctx.runId,
      pipeline: pipeline.pipeline,
      ...(summary.header === undefined ? {} : { sourceId: summary.header.sourceId }),
      in: opts.in,
      out: opts.out,
      failed: failedPath,
      rows: summary.rows,
      batches: summary.batches,
      steps: summary.steps.map((s) => ({
        id: s.id,
        kind: s.kind,
        in: s.in,
        ok: s.ok,
        failed: s.failed,
        dropped: s.dropped,
      })),
      ...(summary.llm === undefined ? {} : { llm: summary.llm }),
      cursor: summary.cursor,
      aborted: summary.aborted,
      durationMs: Date.now() - startedAt,
    }
    emitTo(out, json, report, () => formatReport(file, report), emitOpts)
    setExit(summary.aborted ? EXIT.ERROR : EXIT.OK)
  } catch (err) {
    if (isInputFormatError(err)) {
      fail(EXIT.INVALID, [issue((err as Error).message, 'input')], { runId: ctx.runId })
    } else if (isIoError(err)) {
      fail(EXIT.USAGE, [issue((err as Error).message, 'io')], { runId: ctx.runId })
    } else {
      const { code, issue: found, instructions } = classifyEngineError(err)
      fail(code, [found.keyword === 'error' ? issue(found.message, 'transform') : found], {
        runId: ctx.runId,
        ...(instructions === undefined ? {} : { instructions }),
      })
    }
  } finally {
    await outSink?.close()
    await failedSink?.close()
  }
}
