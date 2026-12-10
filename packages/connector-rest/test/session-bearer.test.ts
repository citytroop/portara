import { makeEngineContext } from '@portara-io/testkit'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { HttpRequest } from '../src/http/request.js'

import { sessionBearerStrategy } from '../src/auth/session-bearer.js'
import { AuthRequiredError, HttpError } from '../src/errors.js'
import { SessionStore, type AuthSession } from '../src/session/store.js'

const now = () => new Date('2026-09-24T10:00:00Z')
const req: HttpRequest = { method: 'GET', url: 'https://x/a' }

function makeSession(overrides: Partial<AuthSession['data']> = {}): AuthSession {
  return {
    strategy: 'session-bearer',
    createdAt: '2026-09-01T00:00:00Z',
    validUntil: '2026-11-30T00:00:00Z',
    data: {
      accessToken: 'old',
      refreshToken: 'refresh-1',
      accessTokenExpiresAt: '2026-09-24T09:59:00Z', // 1 minute before `now`: expired
      ...overrides,
    },
  }
}

describe('sessionBearerStrategy', () => {
  it('valid token applies without calling refresh', async () => {
    const store = new SessionStore(makeEngineContext())
    await store.save(
      makeSession({ accessToken: 'fresh', accessTokenExpiresAt: '2026-09-25T00:00:00Z' }),
    )
    let refreshCalls = 0
    const refresh = async (s: AuthSession): Promise<AuthSession> => {
      refreshCalls++
      return s
    }
    const strategy = sessionBearerStrategy(store, refresh, now)
    const out = await strategy.apply(req)
    expect(out.headers).toEqual({ authorization: 'Bearer fresh' })
    expect(refreshCalls).toBe(0)
  })

  it('defaults to a 5s skew: a token 6s from expiry is used untouched', async () => {
    const store = new SessionStore(makeEngineContext())
    await store.save(
      makeSession({ accessTokenExpiresAt: new Date(now().getTime() + 6_000).toISOString() }),
    )
    let refreshCalls = 0
    const refresh = async (s: AuthSession): Promise<AuthSession> => {
      refreshCalls++
      return s
    }
    const strategy = sessionBearerStrategy(store, refresh, now)
    await strategy.apply(req)
    expect(refreshCalls).toBe(0)
  })

  it('defaults to a 5s skew: a token 4s from expiry triggers a refresh', async () => {
    const store = new SessionStore(makeEngineContext())
    await store.save(
      makeSession({ accessTokenExpiresAt: new Date(now().getTime() + 4_000).toISOString() }),
    )
    let refreshCalls = 0
    const refresh = async (s: AuthSession): Promise<AuthSession> => {
      refreshCalls++
      return { ...s, data: { ...s.data, accessTokenExpiresAt: '2026-09-25T00:00:00Z' } }
    }
    const strategy = sessionBearerStrategy(store, refresh, now)
    await strategy.apply(req)
    expect(refreshCalls).toBe(1)
  })

  it('expired access token triggers exactly one refresh across concurrent apply() calls, and the header carries the new token', async () => {
    const store = new SessionStore(makeEngineContext())
    await store.save(makeSession())
    let refreshCalls = 0
    const refresh = async (s: AuthSession): Promise<AuthSession> => {
      refreshCalls++
      return {
        ...s,
        data: { ...s.data, accessToken: 'new', accessTokenExpiresAt: '2026-09-25T00:00:00Z' },
      }
    }
    const strategy = sessionBearerStrategy(store, refresh, now)
    const results = await Promise.all([
      strategy.apply(req),
      strategy.apply(req),
      strategy.apply(req),
    ])
    expect(refreshCalls).toBe(1)
    for (const r of results) {
      expect(r.headers).toEqual({ authorization: 'Bearer new' })
    }
    expect((await store.load())?.data['accessToken']).toBe('new')
  })

  it('a second apply() around the end of an in-flight refresh still refreshes only once', async () => {
    const store = new SessionStore(makeEngineContext())
    await store.save(makeSession())
    let refreshCalls = 0
    let release = (): void => undefined
    const gate = new Promise<void>((r) => {
      release = r
    })
    const refresh = async (s: AuthSession): Promise<AuthSession> => {
      refreshCalls++
      await gate
      return {
        ...s,
        data: { ...s.data, accessToken: 'new', accessTokenExpiresAt: '2026-09-25T00:00:00Z' },
      }
    }
    const strategy = sessionBearerStrategy(store, refresh, now)
    const p1 = strategy.apply(req)
    // p1 is inside refresh(), waiting on the gate.
    await Promise.resolve()
    release()
    // p2 starts as the refresh settles: whatever the interleaving, the session
    // it decides on is the cached one, so the refresh is never repeated.
    const p2 = strategy.apply(req)
    const [a, b] = await Promise.all([p1, p2])
    expect(refreshCalls).toBe(1)
    expect(a.headers).toEqual({ authorization: 'Bearer new' })
    expect(b.headers).toEqual({ authorization: 'Bearer new' })
    // And once it has settled, a later apply() reuses the refreshed token.
    expect((await strategy.apply(req)).headers).toEqual({ authorization: 'Bearer new' })
    expect(refreshCalls).toBe(1)
  })

  it('a refresh that throws HttpError(400, …) raises AuthRequiredError', async () => {
    const store = new SessionStore(makeEngineContext())
    await store.save(makeSession())
    const refresh = async (): Promise<AuthSession> => {
      throw new HttpError(400, 'terminal', req, 'refresh token invalid')
    }
    const strategy = sessionBearerStrategy(store, refresh, now)
    await expect(strategy.apply(req)).rejects.toMatchObject({
      name: 'AuthRequiredError',
      message: 'session refresh was rejected',
      instructions: 'Run: portara auth <pipeline.yml>',
    })
  })

  it('an AuthRequiredError thrown by refresh propagates unchanged', async () => {
    const store = new SessionStore(makeEngineContext())
    await store.save(makeSession())
    const original = new AuthRequiredError('consent revoked', 'Run: portara auth other.yml')
    const refresh = async (): Promise<AuthSession> => {
      throw original
    }
    const strategy = sessionBearerStrategy(store, refresh, now)
    await expect(strategy.apply(req)).rejects.toBe(original)
  })

  it('a refresh that throws a 5xx HttpError propagates (not converted to AuthRequiredError)', async () => {
    const store = new SessionStore(makeEngineContext())
    await store.save(makeSession())
    const refresh = async (): Promise<AuthSession> => {
      throw new HttpError(503, 'retryable', req, 'upstream unavailable')
    }
    const strategy = sessionBearerStrategy(store, refresh, now)
    await expect(strategy.apply(req)).rejects.toMatchObject({ name: 'HttpError', status: 503 })
  })

  it('missing session raises AuthRequiredError', async () => {
    const store = new SessionStore(makeEngineContext())
    const strategy = sessionBearerStrategy(store, async (s) => s, now)
    await expect(strategy.apply(req)).rejects.toMatchObject({ name: 'AuthRequiredError' })
  })

  it('a session missing accessToken raises AuthRequiredError', async () => {
    const store = new SessionStore(makeEngineContext())
    await store.save({
      strategy: 'session-bearer',
      createdAt: '2026-09-01T00:00:00Z',
      validUntil: '2026-11-30T00:00:00Z',
      data: {},
    })
    const strategy = sessionBearerStrategy(store, async (s) => s, now)
    await expect(strategy.apply(req)).rejects.toMatchObject({ name: 'AuthRequiredError' })
  })

  it('a session file with data missing entirely cannot be loaded at all (SessionStore.load() rejects the shape)', async () => {
    const store = new SessionStore(makeEngineContext())
    await mkdir(dirname(store.path()), { recursive: true })
    await writeFile(
      store.path(),
      JSON.stringify({
        strategy: 'session-bearer',
        createdAt: '2026-09-01T00:00:00Z',
        validUntil: '2026-11-30T00:00:00Z',
        // `data` omitted entirely — the wrong shape, distinct from `data: {}`.
      }),
      'utf8',
    )
    const strategy = sessionBearerStrategy(store, async (s) => s, now)
    await expect(strategy.apply(req)).rejects.toThrow(/corrupt session file/)
  })
})
