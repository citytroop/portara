import {
  type AuthIo,
  type AuthStatus,
  type JsonObject,
  type ValidationIssue,
} from '@portara-io/core'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline/promises'

import { makeCliContext } from '../engine-context.js'
import { classifyEngineError } from '../engine-errors.js'
import { EXIT } from '../exit-codes.js'
import { loadEngine } from '../load-engine.js'
import { emit, setExit } from '../output.js'

export interface AuthOptions {
  /** Paste the redirect URL instead of listening for it (headless machines, remote shells). */
  paste?: boolean
  port?: string
  workDir?: string
  json?: boolean
}

export interface AuthReport {
  ok: boolean
  sourceId?: string
  type?: string
  state?: AuthStatus['state']
  validUntil?: string
  instructions?: string
  /** Whatever the flow reports about the authorisation — accounts, scopes. Never tokens. */
  detail?: JsonObject
  errors?: ValidationIssue[]
}

/** States a run may proceed on; anything else needs `portara auth`. */
const USABLE: AuthStatus['state'][] = ['valid', 'expiring', 'not-required']

const BROWSER = (): string =>
  process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open'

/**
 * The console an interactive flow drives: prompts and progress on stderr, so
 * `--json` keeps stdout for the report alone.
 */
export function cliAuthIo(): AuthIo {
  return {
    print: (line: string) => {
      process.stderr.write(line + '\n')
    },
    prompt: async (question: string) => {
      const rl = createInterface({ input: process.stdin, output: process.stderr })
      try {
        return (await rl.question(question)).trim()
      } finally {
        rl.close()
      }
    },
    // Best effort: a headless machine has no browser, and the URL is on stderr
    // anyway. A failed spawn must never fail the flow.
    open: async (url: string) => {
      try {
        const child = spawn(BROWSER(), [url], { detached: true, stdio: 'ignore' })
        child.on('error', () => undefined)
        child.unref()
      } catch {
        // ignored
      }
    },
  }
}

export function formatReport(file: string, report: AuthReport): string {
  if (report.errors) {
    const lines = report.errors.map((e) => `  ${e.path || '/'}  ${e.message}`)
    // Mirrors extract's formatFailure: an engine failure (e.g. AuthRequiredError)
    // carries `instructions` even on this branch, and a human reading the
    // terminal needs the fix, not just the problem.
    const how = report.instructions === undefined ? '' : `\n  → ${report.instructions}`
    return `✖ ${file}: ${lines.length} problem${lines.length === 1 ? '' : 's'}\n${lines.join('\n')}${how}`
  }
  const mark = report.ok ? '✔' : '✖'
  const until = report.validUntil === undefined ? '' : ` until ${report.validUntil}`
  const how = report.instructions === undefined ? '' : `\n  → ${report.instructions}`
  const detail = report.detail === undefined ? '' : `\n  ${JSON.stringify(report.detail)}`
  return `${mark} ${report.sourceId} (${report.type}): ${report.state}${until}${detail}${how}`
}

/**
 * `portara auth <pipeline.yml>` (login) and `portara auth status <pipeline.yml>`:
 * the engine's own consent/credential flow, and what it stored in `<workDir>/auth/`.
 * Exit 0 when the session is usable, 4 when it is missing or expired.
 */
export async function authCommand(
  file: string,
  opts: AuthOptions,
  action: 'login' | 'status',
): Promise<void> {
  const json = opts.json ?? false
  const fail = (code: number, errors: ValidationIssue[]): void => {
    const report: AuthReport = { ok: false, errors }
    emit(json, report, () => formatReport(file, report))
    setExit(code)
  }

  let port: number | undefined
  if (opts.port !== undefined) {
    port = Number(opts.port)
    if (!Number.isInteger(port) || port < 0 || port > 65_535) {
      fail(EXIT.USAGE, [
        { path: '', message: `--port: "${opts.port}" is not a port number`, keyword: 'usage' },
      ])
      return
    }
  }

  const loaded = await loadEngine(file)
  if (!loaded.ok) {
    fail(loaded.code, loaded.errors)
    return
  }
  const { pipeline, mod, config } = loaded

  const flow = mod.auth
  if (!flow) {
    fail(EXIT.USAGE, [
      {
        path: '/source/type',
        message: `connector "${pipeline.source.type}" has no interactive auth; configure auth: in the YAML`,
        keyword: 'auth',
      },
    ])
    return
  }

  const ctx = makeCliContext(pipeline, {
    ...(opts.workDir === undefined ? {} : { workDir: opts.workDir }),
  })

  let status: AuthStatus
  try {
    status =
      action === 'login'
        ? await flow.run(config, ctx, cliAuthIo(), {
            listen: opts.paste !== true,
            ...(port === undefined ? {} : { port }),
          })
        : await flow.status(config, ctx)
  } catch (err) {
    const { code, issue, instructions } = classifyEngineError(err)
    const report: AuthReport = {
      ok: false,
      sourceId: pipeline.source.id,
      type: pipeline.source.type,
      errors: [issue],
      ...(instructions === undefined ? {} : { instructions }),
    }
    emit(json, report, () => formatReport(file, report))
    setExit(code)
    return
  }

  const report: AuthReport = {
    ok: USABLE.includes(status.state),
    sourceId: pipeline.source.id,
    type: pipeline.source.type,
    state: status.state,
    ...(status.validUntil === undefined ? {} : { validUntil: status.validUntil }),
    ...(status.instructions === undefined ? {} : { instructions: status.instructions }),
    ...(status.detail === undefined ? {} : { detail: status.detail }),
  }
  emit(json, report, () => formatReport(file, report))
  setExit(report.ok ? EXIT.OK : EXIT.AUTH)
}
