import type { ConnectorManifest, JsonObject, ValidationIssue } from '@portara-io/core'

import {
  type Answers,
  askOnTerminal,
  type DraftStatus,
  engineQuestion,
  getAt,
  joinPointer,
  planInterview,
  type Prefill,
  type Question,
  questionsFromIssues,
  renderPipeline,
  type TerminalIo,
  withoutPlaceholders,
} from '@portara-io/config-build'
import { detectFileConfig } from '@portara-io/connector-files'
import { realpathSync } from 'node:fs'
import { access, constants, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, relative, resolve, sep } from 'node:path'
import { stringify } from 'yaml'

import { prefillFor } from '../draft/prefill.js'
import { runTrial, type TrialReport } from '../draft/trial.js'
import { classifyEngineError } from '../engine-errors.js'
import { EXIT } from '../exit-codes.js'
import { loadEngineFromText } from '../load-engine.js'
import { emit, setExit } from '../output.js'
import { parseCount } from '../parse-count.js'
import { builtinRegistry, type Registry } from '../plugins/load.js'
import { isRelativeSpec } from '../plugins/resolve.js'
import { registryFromFlags } from '../plugins/scan.js'

export interface DraftOptions {
  type?: string
  sampleResponse?: string
  answers?: string
  out?: string
  all?: boolean
  trial?: boolean
  sampleRows?: string
  workDir?: string
  json?: boolean
  /** Plugin packages whose engines the interview may use (repeatable `--plugin`). */
  plugin?: string[]
  /** Load every plugin the marker scan finds. */
  allPlugins?: boolean
}

export interface DraftReport {
  ok: boolean
  status?: DraftStatus
  engine?: { type: string; interface?: string; domain?: string }
  questions?: Question[]
  answered?: number
  pipeline?: JsonObject
  yaml?: string
  validation?: { ok: boolean; errors?: ValidationIssue[] }
  trial?: Omit<TrialReport, 'preview'>
  out?: string
  prefill?: { source: 'detect' | 'sample-response' | 'none'; notes: string[] }
  /** Observations that are not errors, e.g. a key not unique in the sample. Never a value. */
  notes?: string[]
  errors?: ValidationIssue[]
  instructions?: string
}

const MAX_ROUNDS = 5

/** An `--answers` file that cannot be read, is not JSON, or is not an object: a usage error (exit 2). */
export class AnswersFileError extends Error {
  constructor(readonly issue: ValidationIssue) {
    super(issue.message)
    this.name = 'AnswersFileError'
  }
}

/**
 * Read and check an answers file. The parser's message is not passed on: it
 * quotes the file, and the file may hold a pasted secret.
 */
export async function readAnswersFile(
  path: string,
): Promise<{ ok: true; answers: Answers } | { ok: false; issue: ValidationIssue }> {
  const fail = (detail: string): { ok: false; issue: ValidationIssue } => ({
    ok: false,
    issue: { path: '', message: `cannot read ${path}: ${detail}`, keyword: 'io' },
  })
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (err) {
    return fail((err as { code?: string }).code ?? 'unreadable')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return fail('not valid JSON')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    return fail('not a JSON object of pointer → answer')
  return { ok: true, answers: parsed as Answers }
}

/** `${env.X}` resolves to a placeholder while drafting, so a secret need not be set (specs/draft-protocol.md, "The answers file"). */
const placeholderEnv: Record<string, string | undefined> = new Proxy(
  {},
  { get: (_t, name) => (typeof name === 'string' ? `<${name}>` : undefined) },
)

const slug = (file: string): string =>
  basename(file, extname(file))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'pipeline'

export interface DraftRun {
  report: DraftReport
  /** For the terminal preview (Task 12); never in the report. */
  preview: JsonObject[]
}

/**
 * One stateless round (specs/draft-protocol.md): pre-fill, plan, validate, trial. Returns the
 * open questions when any remain; the terminal loop feeds answers
 * back in and calls again.
 */
export async function runDraftOnce(
  sample: string | undefined,
  opts: DraftOptions,
  answers: Answers,
  registry: Registry = builtinRegistry(),
): Promise<DraftRun> {
  const parsed = parseCount(opts.sampleRows, '--sample-rows', 200)
  const sampleRows = parsed.ok ? parsed.value : 200 // draftCommand has already rejected a bad count
  const manifests = registry.connectors.map((c) => c.manifest)
  const typed =
    opts.type ??
    (typeof answers['/source/type'] === 'string' ? (answers['/source/type'] as string) : undefined)
  const manifest: ConnectorManifest | undefined =
    typed === undefined ? undefined : registry.findConnector(typed)?.manifest
  if (typed !== undefined && manifest === undefined) {
    return {
      report: {
        ok: false,
        errors: [
          {
            path: '/source/type',
            message: `no registered connector "${typed}"; see portara connectors list. If it comes from a package, pass --plugin <name>`,
            keyword: 'connector',
          },
        ],
      },
      preview: [],
    }
  }
  if (manifest === undefined) {
    // A sample settles the interface, never the engine: a statement CSV may be a plugin's engine, not `csv`
    // (specs/draft-protocol.md, "The engine question"). The detected format's generic engine is offered as the default.
    const q = engineQuestion(manifests, sample === undefined ? {} : { interface: 'file' })
    if (sample !== undefined) {
      const detected = (await detectFileConfig(sample, { sampleRows })).type
      if (q.options?.some((o) => o.value === detected) === true) {
        q.default = detected
        q.confidence = 0.9
      }
    }
    return {
      report: {
        ok: true,
        status: 'needs-answers',
        questions: [q],
        answered: 0,
        pipeline: { version: 1, source: {} },
        validation: { ok: false },
      },
      preview: [],
    }
  }
  const engine = {
    type: manifest.id,
    ...(manifest.interface === undefined ? {} : { interface: manifest.interface }),
    ...(manifest.domain === undefined ? {} : { domain: manifest.domain }),
  }
  const prefill: Prefill = await prefillFor(manifest, {
    ...(sample === undefined ? {} : { sample }),
    ...(opts.sampleResponse === undefined ? {} : { sampleResponse: opts.sampleResponse }),
    sampleRows,
  })
  const prefillSource =
    sample !== undefined && manifest.interface === 'file'
      ? 'detect'
      : opts.sampleResponse !== undefined
        ? 'sample-response'
        : 'none'
  const identityDefaults =
    sample === undefined ? {} : { pipeline: slug(sample), sourceId: slug(sample) }
  const plan = planInterview({
    manifest,
    prefill,
    answers,
    identityDefaults,
    askOptional: opts.all ?? false,
  })
  const pipeline = withPlugins(
    renderPipeline(withoutPlaceholders(plan.engineConfig), manifest, plan.identity),
    recipePluginSpec(registry, manifest.id, opts.out),
  )
  const base: DraftReport = {
    ok: true,
    engine,
    answered: plan.answered,
    pipeline,
    prefill: { source: prefillSource, notes: prefill.notes },
  }
  if (plan.open.length > 0) {
    return {
      report: { ...base, status: 'needs-answers', questions: plan.open, validation: { ok: false } },
      preview: [],
    }
  }
  // Validate exactly as `portara validate` would, with placeholder secrets.
  const text = stringify(pipeline)
  const loaded = await loadEngineFromText(text, '<draft>', { env: placeholderEnv, registry })
  if (!loaded.ok) {
    const questions = questionsFromIssues(
      loaded.errors,
      manifest,
      plan.engineConfig,
      prefill.columns,
      answers,
    )
    return {
      report: {
        ...base,
        status: 'needs-answers',
        questions,
        validation: { ok: false, errors: loaded.errors },
      },
      preview: [],
    }
  }
  const report: DraftReport = {
    ...base,
    status: 'complete',
    questions: [],
    validation: { ok: true },
    yaml: `# drafted by portara draft on ${new Date().toISOString().slice(0, 10)}\n${text}`,
  }
  let preview: JsonObject[] = []
  const wantTrial =
    manifest.interface === 'file'
      ? opts.trial !== false && sample !== undefined
      : opts.trial === true
  if (wantTrial) {
    // An API trial calls the API, so it needs the real credentials: the draft is
    // reloaded with the process environment, and an unset variable stops it before any call.
    let target = loaded
    if (manifest.interface !== 'file') {
      const real = await loadEngineFromText(text, '<draft>', { registry })
      if (!real.ok) {
        const { yaml: _yaml, ...rest } = report
        return {
          report: {
            ...rest,
            ok: false,
            status: 'invalid',
            validation: { ok: false, errors: real.errors },
            errors: real.errors,
          },
          preview: [],
        }
      }
      target = real
    }
    let trial: TrialReport
    try {
      trial = await runTrial(target.mod, target.pipeline, {
        ...(manifest.interface === 'file'
          ? { samplePath: sample as string }
          : { workDir: opts.workDir ?? '.portara' }),
        sampleRows,
      })
    } catch (err) {
      // The engine refused the config (a rule its schema cannot express): a question, not a failure,
      // so the answers given so far are kept.
      if ((err as { name?: string }).name !== 'ConfigError') throw err
      const issue: ValidationIssue = {
        path: '/source',
        message: (err as Error).message,
        keyword: 'config',
      }
      return {
        report: {
          ...base,
          status: 'needs-answers',
          questions: questionsFromIssues(
            [issue],
            manifest,
            plan.engineConfig,
            prefill.columns,
            answers,
          ),
          validation: { ok: false, errors: [issue] },
        },
        preview: [],
      }
    }
    const { preview: p, ...rest } = trial
    preview = p
    report.trial = rest
    if (trial.distinctKeys < trial.rows) {
      report.notes = [
        `the chosen key is not unique in the sample: ${trial.distinctKeys} distinct keys for ${trial.rows} rows; not an error, since overlapping exports repeat rows`,
      ]
    }
    // A reject that names a column reopens that column's question, once: only when it was never answered.
    // A name that is not a column of the sample is a fieldMap output, so its expression is reopened.
    const column = trial.rejects.find((r) => r.column !== undefined)?.column
    if (column !== undefined) {
      const isColumn = prefill.columns.includes(column)
      const property = `${isColumn ? '/source/fields' : '/source/fieldMap'}${joinPointer([column])}`
      const asked = Object.keys(answers).some((k) => k === property || k.startsWith(`${property}/`))
      if (!asked) {
        const reason = trial.rejects.find((r) => r.column === column)?.reason ?? 'rejected'
        // The current value is the default, so Enter (or answering it back) insists on it.
        const current = getAt(pipeline, property)
        const { yaml: _yaml, ...open } = report
        return {
          report: {
            ...open,
            status: 'needs-answers',
            questions: [
              {
                property,
                message: `${trial.rejected} of ${trial.rows + trial.rejected} sampled rows rejected: ${reason}`,
                kind: isColumn ? 'raw' : 'map',
                ...(isColumn ? {} : { options: prefill.columns.map((value) => ({ value })) }),
                ...(current === undefined ? {} : { default: current }),
                required: false,
                group: isColumn ? 'fields' : 'fieldMap',
              },
            ],
          },
          preview,
        }
      }
    }
  }
  return { report, preview }
}

/**
 * How the drafted recipe names the plugin that registered source `id`, or
 * `undefined` for a built-in engine. A package name is written as given; a
 * `./` or `../` spec (relative to cwd) is rebased to the folder of the `--out`
 * file (cwd when printing), so `validate` on the written file finds it.
 */
function recipePluginSpec(
  registry: Registry,
  id: string,
  out: string | undefined,
): string | undefined {
  const plugin = registry.plugins.find((p) => p.sources.includes(id))
  if (plugin === undefined) return undefined
  if (!isRelativeSpec(plugin.spec)) return plugin.spec
  const cwd = process.cwd()
  // Through realpath: `cwd` is already one, and an `--out` spelled through a link
  // (macOS /var -> /private/var) would otherwise climb to the root and back.
  const recipeDir = out === undefined ? cwd : realOrSelf(dirname(resolve(cwd, out)))
  const rel = relative(recipeDir, resolve(cwd, plugin.spec)).split(sep).join('/')
  return rel === '..' || rel.startsWith('../') ? rel : `./${rel}`
}

function realOrSelf(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/**
 * A pipeline whose engine came from a plugin names that package under `plugins:`,
 * after `pipeline`/`description`, so the written file runs on its own.
 */
function withPlugins(pipeline: JsonObject, spec: string | undefined): JsonObject {
  if (spec === undefined) return pipeline
  const out: JsonObject = {}
  let placed = false
  const place = (): void => {
    if (!placed) out['plugins'] = [spec]
    placed = true
  }
  for (const [k, v] of Object.entries(pipeline)) {
    if (k !== 'version' && k !== 'pipeline' && k !== 'description') place()
    out[k] = v
  }
  place()
  return out
}

function formatReport(r: DraftReport): string {
  if (!r.ok)
    return `✖ draft: ${(r.errors ?? []).map((e) => `${e.path || '/'} ${e.message}`).join('; ')}`
  const lines: string[] = []
  if (r.status === 'needs-answers') {
    lines.push(
      `? ${r.questions?.length ?? 0} question(s) remain; answer them with --answers <file> keyed by the pointers below:`,
    )
    for (const q of r.questions ?? [])
      lines.push(
        `  ${q.property.padEnd(36)} ${q.kind.padEnd(8)} ${q.message}${q.options === undefined ? '' : `  options: ${JSON.stringify(q.options.map((o) => o.value))}`}`,
      )
    return lines.join('\n')
  }
  if (r.status === 'invalid')
    return `✖ draft: still invalid after ${MAX_ROUNDS} rounds\n${(r.validation?.errors ?? []).map((e) => `  ${e.path} ${e.message}`).join('\n')}`
  lines.push(`✔ draft complete (${r.engine?.type})${r.out === undefined ? '' : ` → ${r.out}`}`)
  if (r.trial !== undefined)
    lines.push(
      `  trial: ${r.trial.rows} rows, ${r.trial.rejected} rejected, ${r.trial.distinctKeys} distinct keys`,
    )
  for (const n of r.notes ?? []) lines.push(`  note: ${n}`)
  if (r.out === undefined && r.yaml !== undefined) lines.push('', r.yaml)
  return lines.join('\n')
}

export interface DraftIo extends TerminalIo {
  isTty: boolean
}

function formatPreview(rows: JsonObject[]): string {
  if (rows.length === 0) return '  (no rows read)'
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))].slice(0, 8)
  const cell = (v: unknown): string => {
    const s = typeof v === 'string' ? v : (JSON.stringify(v) ?? '')
    return s.length > 24 ? `${s.slice(0, 23)}…` : s
  }
  const widths = cols.map((c) => Math.max(c.length, ...rows.map((r) => cell(r[c]).length)))
  const line = (vals: string[]): string =>
    `  ${vals.map((v, i) => v.padEnd(widths[i] ?? 0)).join('  ')}`
  return [line(cols), ...rows.map((r) => line(cols.map((c) => cell(r[c]))))].join('\n')
}

/**
 * The terminal channel (specs/draft-protocol.md): ask every open question, feed the answers
 * back into another stateless round, until complete or MAX_ROUNDS. The
 * preview of the first five mapped rows is printed here and nowhere else.
 */
export async function draftInteractive(
  sample: string | undefined,
  opts: DraftOptions,
  io: DraftIo,
  registry: Registry = builtinRegistry(),
): Promise<DraftReport> {
  let answers: Answers = {}
  if (opts.answers !== undefined) {
    const read = await readAnswersFile(opts.answers)
    if (!read.ok) throw new AnswersFileError(read.issue)
    answers = read.answers
  }
  let run = await runDraftOnce(sample, opts, answers, registry)
  let stopped = false
  for (
    let round = 0;
    round < MAX_ROUNDS && run.report.ok && run.report.status === 'needs-answers';
    round++
  ) {
    let given: Answers
    try {
      given = await askOnTerminal(run.report.questions ?? [], io)
    } catch (err) {
      if (!(err as Error).message.includes('input ended')) throw err
      stopped = true // nothing new: report what stands
      break
    }
    if (Object.keys(given).length === 0) {
      stopped = true // nothing new: stop rather than loop
      break
    }
    answers = { ...answers, ...given }
    run = await runDraftOnce(sample, opts, answers, registry)
  }
  const { report, preview } = run
  if (report.ok && report.status === 'needs-answers' && !stopped) report.status = 'invalid'
  if (report.status === 'complete') {
    if (report.trial !== undefined)
      io.output.write(
        `\npreview (first ${preview.length} rows, shown on this terminal only):\n${formatPreview(preview)}\n\n`,
      )
    if (opts.out !== undefined && report.yaml !== undefined) {
      await writeFile(opts.out, report.yaml)
      report.out = opts.out
    }
  }
  io.output.write(`${formatReport(report)}\n`)
  return report
}

/** `portara draft [<sample>]`, non-interactive path. Task 12 adds the terminal loop in front of this. */
export async function draftCommand(sample: string | undefined, opts: DraftOptions): Promise<void> {
  const json = opts.json ?? false
  const count = parseCount(opts.sampleRows, '--sample-rows', 200)
  if (!count.ok) {
    emit(json, { ok: false, errors: [count.issue] }, () => `✖ ${count.issue.message}`)
    setExit(EXIT.USAGE)
    return
  }
  let answers: Answers = {}
  if (opts.answers !== undefined) {
    const read = await readAnswersFile(opts.answers)
    if (!read.ok) {
      emit(json, { ok: false, errors: [read.issue] }, () => `✖ ${read.issue.message}`)
      setExit(EXIT.USAGE)
      return
    }
    answers = read.answers
  }
  if (sample !== undefined) {
    try {
      await access(sample, constants.R_OK)
    } catch (err) {
      emit(
        json,
        {
          ok: false,
          errors: [
            {
              path: '',
              message: `cannot read ${sample}: ${(err as Error).message}`,
              keyword: 'io',
            },
          ],
        },
        () => `✖ cannot read ${sample}`,
      )
      setExit(EXIT.USAGE)
      return
    }
  }
  if (opts.sampleResponse !== undefined) {
    try {
      await access(opts.sampleResponse, constants.R_OK)
    } catch (err) {
      emit(
        json,
        {
          ok: false,
          errors: [
            {
              path: '',
              message: `cannot read ${opts.sampleResponse}: ${(err as Error).message}`,
              keyword: 'io',
            },
          ],
        },
        () => `✖ cannot read ${opts.sampleResponse}`,
      )
      setExit(EXIT.USAGE)
      return
    }
  }
  const plugins = await registryFromFlags(opts, process.cwd())
  if (!plugins.ok) {
    emit(json, { ok: false, errors: plugins.errors }, () =>
      plugins.errors.map((e) => `✖ ${e.message}`).join('\n'),
    )
    setExit(EXIT.INVALID)
    return
  }
  const { registry } = plugins
  if (!json && process.stdout.isTTY === true && process.stdin.isTTY === true) {
    try {
      const report = await draftInteractive(
        sample,
        opts,
        { input: process.stdin, output: process.stdout, isTty: true },
        registry,
      )
      setExit(!report.ok || report.status === 'invalid' ? EXIT.INVALID : EXIT.OK)
    } catch (err) {
      if (err instanceof AnswersFileError) {
        process.stdout.write(`✖ ${err.issue.message}\n`)
        setExit(EXIT.USAGE)
        return
      }
      const { code, issue } = classifyEngineError(err)
      process.stdout.write(`✖ draft: ${issue.message}\n`)
      setExit(code)
    }
    return
  }
  let run: DraftRun
  try {
    run = await runDraftOnce(sample, opts, answers, registry)
  } catch (err) {
    const { code, issue, instructions } = classifyEngineError(err)
    emit(
      json,
      { ok: false, errors: [issue], ...(instructions === undefined ? {} : { instructions }) },
      () => `✖ draft: ${issue.message}`,
    )
    setExit(code)
    return
  }
  const { report } = run
  if (!report.ok) {
    emit(json, report, () => formatReport(report))
    setExit(EXIT.INVALID)
    return
  }
  if (report.status === 'complete' && opts.out !== undefined && report.yaml !== undefined) {
    try {
      await writeFile(opts.out, report.yaml)
      report.out = opts.out
    } catch (err) {
      emit(
        json,
        {
          ok: false,
          errors: [
            {
              path: '',
              message: `cannot write ${opts.out}: ${(err as Error).message}`,
              keyword: 'io',
            },
          ],
        },
        () => `✖ cannot write ${opts.out}`,
      )
      setExit(EXIT.USAGE)
      return
    }
  }
  emit(json, report, () => formatReport(report))
  setExit(report.status === 'invalid' ? EXIT.INVALID : EXIT.OK)
}
