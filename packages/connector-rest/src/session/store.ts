import type { AuthStatus, EngineContext, JsonObject } from '@portara-io/core'

import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { AuthRequiredError } from '../errors.js'

/** A persisted interactive-auth session: strategy id, validity window, and opaque data. */
export interface AuthSession {
  strategy: string
  createdAt: string
  /** ISO-8601. The session (and any bearer token derived from it) is unusable past this instant. */
  validUntil: string
  /** Strategy-specific payload, e.g. `{ accessToken, refreshToken, accessTokenExpiresAt }`. */
  data: JsonObject
}

const isEnoent = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && (err as NodeJS.ErrnoException).code === 'ENOENT'

const isJsonObject = (v: unknown): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * A syntactically valid JSON file can still be the wrong shape (e.g. `{}`, or a
 * `validUntil` that isn't a date) — that must fail closed too, not fall through
 * `sessionStatus` as an accidental `valid`.
 */
const isAuthSession = (v: unknown): v is AuthSession =>
  isJsonObject(v) &&
  typeof v['strategy'] === 'string' &&
  typeof v['createdAt'] === 'string' &&
  typeof v['validUntil'] === 'string' &&
  !Number.isNaN(Date.parse(v['validUntil'])) &&
  isJsonObject(v['data'])

/**
 * Persists one engine's interactive-auth session under `<workDir>/auth/<sourceId>.json`,
 * mode 0600 (readable only by the running user; the file holds bearer tokens or
 * consent-flow secrets).
 */
export class SessionStore {
  private readonly filePath: string

  constructor(ctx: EngineContext) {
    this.filePath = join(ctx.workDir, 'auth', `${ctx.sourceId}.json`)
  }

  path(): string {
    return this.filePath
  }

  /**
   * `undefined` when no session has been saved yet. A corrupt file fails closed
   * as `AuthRequiredError` — the CLI then exits 4 with the way out, instead of
   * exiting 1 with a message nobody can act on. Re-authorising rewrites the file.
   */
  async load(): Promise<AuthSession | undefined> {
    let text: string
    try {
      text = await readFile(this.filePath, 'utf8')
    } catch (err) {
      if (isEnoent(err)) return undefined
      throw err
    }
    const corrupt = (): never => {
      throw new AuthRequiredError(
        `corrupt session file: ${this.filePath}`,
        'Run: portara auth <pipeline.yml> to re-authorise (the file will be rewritten)',
      )
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return corrupt()
    }
    if (!isAuthSession(parsed)) return corrupt()
    return parsed
  }

  async save(session: AuthSession): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true })
    await writeFile(this.filePath, JSON.stringify(session, null, 2), { mode: 0o600 })
    // Belt and suspenders: writeFile's mode is subject to umask; force it.
    await chmod(this.filePath, 0o600)
  }

  async clear(): Promise<void> {
    try {
      await rm(this.filePath)
    } catch (err) {
      if (isEnoent(err)) return
      throw err
    }
  }
}

const DAY_MS = 86_400_000

/**
 * Classifies a session against `now`: `missing` (no session), `expired`
 * (`validUntil` has passed), `expiring` (within `renewBeforeMs` of expiry,
 * default 7 days), else `valid`.
 */
export function sessionStatus(
  session: AuthSession | undefined,
  now: Date,
  renewBeforeMs = 7 * DAY_MS,
): AuthStatus {
  if (!session) return { state: 'missing' }
  const validUntil = Date.parse(session.validUntil)
  if (Number.isNaN(validUntil)) {
    // Defense in depth: SessionStore.load() rejects this shape, but sessionStatus
    // is a pure function callers may feed a session directly — never report `valid`
    // for a validUntil that isn't a parseable date.
    return {
      state: 'expired',
      validUntil: session.validUntil,
      instructions: 'session validUntil is not a valid date; treat as expired',
    }
  }
  const nowMs = now.getTime()
  if (validUntil <= nowMs) return { state: 'expired', validUntil: session.validUntil }
  if (validUntil - nowMs <= renewBeforeMs) {
    return { state: 'expiring', validUntil: session.validUntil }
  }
  return { state: 'valid', validUntil: session.validUntil }
}

/**
 * The session, when it is usable (`valid` or `expiring`). Throws
 * `AuthRequiredError` when missing or expired: fail closed before any HTTP call.
 */
export async function requireSession(
  store: SessionStore,
  now: () => Date,
  instructions: string,
): Promise<AuthSession> {
  const session = await store.load()
  const status = sessionStatus(session, now())
  if (session && (status.state === 'valid' || status.state === 'expiring')) {
    return session
  }
  throw new AuthRequiredError(`session is ${status.state}`, instructions)
}
