import type { AuthSession, SessionStore } from '../session/store.js'
import type { AuthStrategy } from './strategy.js'

import { AuthRequiredError, HttpError } from '../errors.js'

const DEFAULT_SKEW_MS = 5_000
const REFRESH_INSTRUCTIONS = 'Run: portara auth <pipeline.yml>'

export interface SessionBearerOptions {
  /** How far before `accessTokenExpiresAt` a refresh is triggered. Default 5s. */
  skewMs?: number
}

function readString(data: AuthSession['data'], field: string): string | undefined {
  const v = data[field]
  return typeof v === 'string' ? v : undefined
}

function requireAccessToken(session: AuthSession): string {
  const token = readString(session.data, 'accessToken')
  if (token === undefined) {
    throw new AuthRequiredError('session is missing accessToken', REFRESH_INSTRUCTIONS)
  }
  return token
}

function isExpired(session: AuthSession, skewMs: number, now: () => Date): boolean {
  const expiresAt = readString(session.data, 'accessTokenExpiresAt')
  if (expiresAt === undefined) return false
  return Date.parse(expiresAt) - skewMs <= now().getTime()
}

/** A 4xx refresh failure, or an existing AuthRequiredError, means "go run portara auth" — never retried. */
function translateRefreshError(err: unknown): unknown {
  if (err instanceof AuthRequiredError) return err
  if (err instanceof HttpError && err.status >= 400 && err.status < 500) {
    return new AuthRequiredError('session refresh was rejected', REFRESH_INSTRUCTIONS)
  }
  return err
}

/**
 * Applies `Authorization: Bearer <accessToken>` from a `SessionStore`, refreshing
 * through `refresh()` when the token is within `skewMs` of `accessTokenExpiresAt`.
 * Concurrent `apply()` calls share one in-flight refresh; a missing session or
 * access token, or a rejected refresh, fails closed with `AuthRequiredError`.
 */
export function sessionBearerStrategy(
  store: SessionStore,
  refresh: (session: AuthSession) => Promise<AuthSession>,
  now: () => Date,
  opts: SessionBearerOptions = {},
): AuthStrategy {
  const skewMs = opts.skewMs ?? DEFAULT_SKEW_MS

  let cached: AuthSession | undefined
  let loadPromise: Promise<AuthSession> | undefined
  let refreshPromise: Promise<AuthSession> | undefined

  function loadSession(): Promise<AuthSession> {
    if (cached) return Promise.resolve(cached)
    loadPromise ??= store
      .load()
      .then((loaded) => {
        if (!loaded) throw new AuthRequiredError('no session found', REFRESH_INSTRUCTIONS)
        cached = loaded
        return loaded
      })
      .finally(() => {
        loadPromise = undefined
      })
    return loadPromise
  }

  function ensureFresh(session: AuthSession): Promise<AuthSession> {
    // The caller captured `session` before awaiting; another apply() may have
    // refreshed it since. Decide on the cached session, never on the captured
    // one, so a stale capture cannot start a second refresh of a token that is
    // already fresh.
    const current = cached ?? session
    if (!isExpired(current, skewMs, now)) return Promise.resolve(current)
    refreshPromise ??= refresh(current)
      .then(async (next) => {
        await store.save(next)
        cached = next
        return next
      })
      .catch((err: unknown) => {
        throw translateRefreshError(err)
      })
      .finally(() => {
        refreshPromise = undefined
      })
    return refreshPromise
  }

  return {
    async apply(req) {
      const session = await loadSession()
      const fresh = await ensureFresh(session)
      const token = requireAccessToken(fresh)
      return { ...req, headers: { ...req.headers, authorization: `Bearer ${token}` } }
    },
  }
}
