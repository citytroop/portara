import type {
  Cursor,
  JsonObject,
  SourceEngine,
  SourceProfile,
  StreamDescriptor,
  ValidationIssue,
} from '@portara-io/core'

import { buildProfile, collectSamples, type ProfileStreamInput } from '@portara-io/config-build'
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { makeCliContext } from '../engine-context.js'
import { classifyEngineError } from '../engine-errors.js'
import { EXIT } from '../exit-codes.js'
import { loadEngine } from '../load-engine.js'
import { emit, setExit } from '../output.js'
import { parseCount } from '../parse-count.js'

const CACHE_MODES = ['read-through', 'replay', 'record', 'off']

export interface IntrospectOptions {
  stream?: string[]
  sampleRows?: string
  samples?: string
  cache?: string
  workDir?: string
  out?: string
  verbose?: boolean
  json?: boolean
}

export interface IntrospectReport {
  ok: boolean
  path?: string
  samplesPath?: string
  profile?: SourceProfile
  errors?: ValidationIssue[]
  instructions?: string
}

function formatProfile(p: SourceProfile): string {
  const lines = [
    `✔ profile of ${p.type}:${p.sourceId} (${p.pipeline}) — ${p.streams.length} stream(s)`,
  ]
  for (const s of p.streams) {
    lines.push(
      `  ${s.name}: ${s.rowsSampled} rows sampled, cursor ${s.cursorKind ?? 'none'}${s.candidateKeys.length === 0 ? '' : `, candidate key ${s.candidateKeys.map((k) => k.join('+')).join(' | ')}`}`,
    )
    lines.push(
      `    ${'field'.padEnd(28)} ${'type'.padEnd(10)} ${'nulls'.padStart(6)} ${'distinct'.padStart(9)}  shapes`,
    )
    for (const f of s.fields) {
      const marks = `${f.candidateKey ? 'K' : ' '}${f.candidateCursor ? 'C' : ' '}`
      const look = f.textLooksLike === undefined ? f.type : `${f.type}/${f.textLooksLike.kind}`
      lines.push(
        `  ${marks} ${f.path.padEnd(28)} ${look.padEnd(10)} ${String(f.nulls).padStart(6)} ${`${f.distinct}${f.distinctCapped ? '+' : ''}`.padStart(9)}  ${f.shapes
          .slice(0, 3)
          .map((x) => x.shape)
          .join(' ')}`,
      )
    }
  }
  return lines.join('\n')
}

/** Read `stream` until `max` rows are seen; the engine's cache and budget apply. */
async function sampleStream(
  engine: SourceEngine,
  stream: StreamDescriptor,
  max: number,
): Promise<ProfileStreamInput> {
  const rows: JsonObject[] = []
  let batchesRead = 0
  let cursor: Cursor | undefined
  for await (const batch of engine.read(stream)) {
    batchesRead++
    cursor = batch.cursor
    for (const r of batch.rows) rows.push(r.payload)
    if (rows.length >= max) break
  }
  // A batch can overshoot the cap; the profile counts `--sample-rows` rows at most.
  return {
    descriptor: stream,
    rows: rows.slice(0, max),
    batchesRead,
    ...(cursor === undefined ? {} : { cursor }),
  }
}

/** `portara introspect <pipeline.yml>` — a value-free Source Profile under <workDir>/profiles/ (specs/source-profile.md). */
export async function introspectCommand(file: string, opts: IntrospectOptions): Promise<void> {
  const json = opts.json ?? false
  const fail = (code: number, errors: ValidationIssue[], instructions?: string): void => {
    emit(
      json,
      {
        ok: false,
        errors,
        ...(instructions === undefined ? {} : { instructions }),
      } satisfies IntrospectReport,
      () =>
        `✖ ${file}: ${errors.map((e) => e.message).join('; ')}${instructions === undefined ? '' : `\n  ${instructions}`}`,
    )
    setExit(code)
  }
  if (opts.cache !== undefined && !CACHE_MODES.includes(opts.cache)) {
    fail(EXIT.USAGE, [
      { path: '', message: `--cache: unknown mode "${opts.cache}"`, keyword: 'usage' },
    ])
    return
  }
  const rowsOpt = parseCount(opts.sampleRows, '--sample-rows', 200)
  const samplesOpt = parseCount(opts.samples, '--samples', 0, 0)
  for (const o of [rowsOpt, samplesOpt]) {
    if (!o.ok) {
      fail(EXIT.USAGE, [o.issue])
      return
    }
  }
  if (!rowsOpt.ok || !samplesOpt.ok) return
  const sampleRows = rowsOpt.value
  const samples = samplesOpt.value
  const loaded = await loadEngine(file)
  if (!loaded.ok) {
    fail(loaded.code, loaded.errors)
    return
  }
  const { pipeline, mod, config } = loaded
  if (opts.cache !== undefined) {
    if (mod.manifest.capabilities.rawResponseCache !== true) {
      fail(EXIT.USAGE, [
        {
          path: '',
          message: `--cache: ${pipeline.source.type} has no response cache`,
          keyword: 'usage',
        },
      ])
      return
    }
    const cache = config['cache']
    config['cache'] = {
      ...(typeof cache === 'object' && cache !== null && !Array.isArray(cache) ? cache : {}),
      mode: opts.cache,
    }
  }
  const ctx = makeCliContext(pipeline, {
    ...(opts.workDir === undefined ? {} : { workDir: opts.workDir }),
    ...(opts.verbose === undefined ? {} : { verbose: opts.verbose }),
  })
  let streamsInput: ProfileStreamInput[]
  let engine: SourceEngine | undefined
  try {
    engine = await mod.create(config, ctx)
    const discovered = await engine.discover()
    const wanted = [...new Set(opts.stream ?? [])]
    const missing = wanted.filter((n) => !discovered.some((s) => s.name === n))
    if (missing.length > 0) {
      fail(EXIT.USAGE, [
        {
          path: '',
          message: `--stream: no stream ${missing.join(', ')} (available: ${discovered.map((s) => s.name).join(', ')})`,
          keyword: 'usage',
        },
      ])
      return
    }
    const selected =
      wanted.length === 0 ? discovered : discovered.filter((s) => wanted.includes(s.name))
    streamsInput = []
    for (const s of selected) streamsInput.push(await sampleStream(engine, s, sampleRows))
  } catch (err) {
    const { code, issue, instructions } = classifyEngineError(err)
    fail(code, [issue], instructions)
    return
  } finally {
    await engine?.close?.()
  }
  const input = {
    sourceId: pipeline.source.id,
    type: pipeline.source.type,
    pipeline: pipeline.pipeline,
    runId: ctx.runId,
    generatedAt: ctx.now().toISOString(),
    sampleRows,
    streams: streamsInput,
  }
  const profile = buildProfile(input)
  const dir = join(ctx.workDir, 'profiles')
  const path = opts.out === undefined ? join(dir, `${pipeline.source.id}.json`) : resolve(opts.out)
  const report: IntrospectReport = { ok: true, path, profile }
  try {
    await mkdir(dir, { recursive: true })
    await writeFile(path, JSON.stringify(profile, null, 2) + '\n')
    if (samples > 0) {
      const samplesPath = join(dir, `${pipeline.source.id}.samples.json`)
      // An existing file keeps its old mode when overwritten, so it is removed first and the new
      // one is created exclusively at 0600: there is no moment at which raw values sit in a wider file.
      await rm(samplesPath, { force: true })
      await writeFile(samplesPath, JSON.stringify(collectSamples(input, samples), null, 2) + '\n', {
        mode: 0o600,
        flag: 'wx',
      })
      await chmod(samplesPath, 0o600) // the umask can only narrow it; this pins it exactly
      report.samplesPath = samplesPath
    }
  } catch (err) {
    fail(EXIT.USAGE, [
      { path: '', message: `cannot write ${path}: ${(err as Error).message}`, keyword: 'io' },
    ])
    return
  }
  emit(
    json,
    report,
    () =>
      `${formatProfile(profile)}\n  written to ${path}${report.samplesPath === undefined ? '' : `\n  samples (raw values, mode 0600) in ${report.samplesPath}`}`,
  )
  setExit(EXIT.OK)
}
