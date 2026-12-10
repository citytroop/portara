import { createVerify, generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import { decodeJwt } from '../src/auth/jwt.js'
import { authStrategy } from '../src/auth/strategy.js'
import { AuthRequiredError } from '../src/errors.js'
import { requestKey, type HttpRequest } from '../src/http/request.js'
import { fakeFetch } from './fake-fetch.js'

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
const req: HttpRequest = { method: 'GET', url: 'https://x/a' }
const now = () => new Date('2026-09-24T10:00:00Z')
const deps = { fetch: fakeFetch([]).fetch, now, readFile: async () => pem }

describe('auth strategies', () => {
  it('none leaves the request untouched', async () => {
    expect(await authStrategy(undefined, deps).apply(req)).toEqual(req)
  })
  it('api-key in header / query', async () => {
    expect(
      (
        await authStrategy(
          { strategy: 'api-key', in: 'header', name: 'X-Key', value: 'k' },
          deps,
        ).apply(req)
      ).headers,
    ).toEqual({ 'X-Key': 'k' })
    expect(
      (
        await authStrategy(
          { strategy: 'api-key', in: 'query', name: 'key', value: 'k' },
          deps,
        ).apply(req)
      ).query,
    ).toEqual({ key: 'k' })
  })
  it('bearer', async () => {
    expect(
      (await authStrategy({ strategy: 'bearer', token: 't' }, deps).apply(req)).headers,
    ).toEqual({ authorization: 'Bearer t' })
  })
  it('jwt-rs256 signs a token the public key verifies, with iss/aud/iat/exp and kid', async () => {
    const s = authStrategy(
      {
        strategy: 'jwt-rs256',
        privateKeyPath: '/k.pem',
        keyId: 'app-1',
        issuer: 'me',
        audience: 'api',
        ttlSeconds: 600,
      },
      deps,
    )
    const out = await s.apply(req)
    const token = out.headers?.['authorization']?.replace('Bearer ', '') ?? ''
    const { header, claims } = decodeJwt(token)
    expect(header).toEqual({ alg: 'RS256', typ: 'JWT', kid: 'app-1' })
    expect(claims).toEqual({ iss: 'me', aud: 'api', iat: 1790244000, exp: 1790244600 })
    const [h, p, sig] = token.split('.')
    expect(
      createVerify('RSA-SHA256')
        .update(`${h}.${p}`)
        .verify(publicKey, sig ?? '', 'base64url'),
    ).toBe(true)
  })
  it('jwt strategy applies after requestKey: the key of the authed request equals the unauthed key', async () => {
    const s = authStrategy(
      { strategy: 'jwt-rs256', privateKey: pem, issuer: 'me', audience: 'api' },
      deps,
    )
    expect(requestKey(await s.apply(req))).toBe(requestKey(req))
  })
  it('bearer and api-key (header) strategies apply after requestKey too: header-only credentials never change the cache key', async () => {
    const bearer = authStrategy({ strategy: 'bearer', token: 't' }, deps)
    expect(requestKey(await bearer.apply(req))).toBe(requestKey(req))
    const apiKeyHeader = authStrategy(
      { strategy: 'api-key', in: 'header', name: 'X-Key', value: 'k' },
      deps,
    )
    expect(requestKey(await apiKeyHeader.apply(req))).toBe(requestKey(req))
  })
  it('oauth2-client-credentials fetches a token once and reuses it until expiry', async () => {
    const { fetch, calls } = fakeFetch([
      {
        match: (u) => u === 'https://idp/token',
        reply: () => ({ body: { access_token: 'T', expires_in: 3600 } }),
      },
    ])
    const s = authStrategy(
      {
        strategy: 'oauth2-client-credentials',
        tokenUrl: 'https://idp/token',
        clientId: 'id',
        clientSecret: 'sec',
        scope: 'read',
      },
      { ...deps, fetch },
    )
    await s.apply(req)
    const out = await s.apply(req)
    expect(out.headers).toEqual({ authorization: 'Bearer T' })
    expect(calls.length).toBe(1)
    expect(String(calls[0]?.init.body)).toContain('grant_type=client_credentials')
    expect(calls[0]?.init.headers).toMatchObject({
      authorization: `Basic ${Buffer.from('id:sec').toString('base64')}`,
    })
  })
  it('oauth2-client-credentials with credentials: body sends client_id/client_secret in the body and no Authorization header', async () => {
    const { fetch, calls } = fakeFetch([
      {
        match: (u) => u === 'https://idp/token',
        reply: () => ({ body: { access_token: 'T2', expires_in: 3600 } }),
      },
    ])
    const s = authStrategy(
      {
        strategy: 'oauth2-client-credentials',
        tokenUrl: 'https://idp/token',
        clientId: 'id',
        clientSecret: 'sec',
        credentials: 'body',
      },
      { ...deps, fetch },
    )
    const out = await s.apply(req)
    expect(out.headers).toEqual({ authorization: 'Bearer T2' })
    expect(calls[0]?.init.headers).not.toHaveProperty('authorization')
    expect(String(calls[0]?.init.body)).toContain('client_id=id&client_secret=sec')
  })
  it('oauth2-client-credentials: concurrent apply() calls while a fetch is in flight share one request', async () => {
    let resolveReply: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      resolveReply = resolve
    })
    const { fetch, calls } = fakeFetch([
      {
        match: (u) => u === 'https://idp/token',
        reply: () => ({ body: { access_token: 'T3', expires_in: 3600 } }),
      },
    ])
    const gatedFetch: typeof fetch = async (url, init) => {
      await gate
      return fetch(url, init)
    }
    const s = authStrategy(
      {
        strategy: 'oauth2-client-credentials',
        tokenUrl: 'https://idp/token',
        clientId: 'id',
        clientSecret: 'sec',
      },
      { ...deps, fetch: gatedFetch },
    )
    const p1 = s.apply(req)
    const p2 = s.apply(req)
    resolveReply?.()
    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1.headers).toEqual({ authorization: 'Bearer T3' })
    expect(r2.headers).toEqual({ authorization: 'Bearer T3' })
    expect(calls.length).toBe(1)
  })
  it('oauth2-client-credentials: non-2xx from the token endpoint throws AuthRequiredError', async () => {
    const { fetch } = fakeFetch([
      {
        match: (u) => u === 'https://idp/token',
        reply: () => ({ status: 401, body: { message: 'unauthorized' } }),
      },
    ])
    const s = authStrategy(
      {
        strategy: 'oauth2-client-credentials',
        tokenUrl: 'https://idp/token',
        clientId: 'id',
        clientSecret: 'sec',
      },
      { ...deps, fetch },
    )
    await expect(s.apply(req)).rejects.toMatchObject({
      name: 'AuthRequiredError',
      message: 'token endpoint returned 401',
      instructions: 'Check clientId/clientSecret/scope.',
    })
  })
  it('oauth2-client-credentials: a body `error` field fails closed even at HTTP 200', async () => {
    const { fetch } = fakeFetch([
      {
        match: (u) => u === 'https://idp/token',
        reply: () => ({
          body: { error: 'invalid_request', error_description: 'Missing parameters' },
        }),
      },
    ])
    const s = authStrategy(
      {
        strategy: 'oauth2-client-credentials',
        tokenUrl: 'https://idp/token',
        clientId: 'id',
        clientSecret: 'sec',
      },
      { ...deps, fetch },
    )
    const err: unknown = await s.apply(req).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(AuthRequiredError)
    expect((err as Error).message).toContain('invalid_request')
    expect((err as Error).message).toContain('Missing parameters')
    expect((err as AuthRequiredError).instructions).toBe('Check clientId/clientSecret/scope.')
  })
  it('oauth2-client-credentials: scales the refresh margin down for a short-lived token (min(60s, 10% lifetime))', async () => {
    let clock = new Date('2026-09-24T10:00:00Z')
    const { fetch, calls } = fakeFetch([
      {
        match: (u) => u === 'https://idp/token',
        reply: () => ({ body: { access_token: 'T5', expires_in: '33' } }),
      },
    ])
    const s = authStrategy(
      {
        strategy: 'oauth2-client-credentials',
        tokenUrl: 'https://idp/token',
        clientId: 'id',
        clientSecret: 'sec',
      },
      { ...deps, fetch, now: () => clock },
    )
    await s.apply(req)
    expect(calls.length).toBe(1)
    // margin = min(60, floor(33/10)) = 3s: the token is treated as usable for 30s.
    clock = new Date(clock.getTime() + 29_000)
    await s.apply(req)
    expect(calls.length).toBe(1)
    clock = new Date(clock.getTime() + 2_000) // 31s total: past the margin-adjusted expiry
    await s.apply(req)
    expect(calls.length).toBe(2)
  })
  it('oauth2-client-credentials: unwraps an aplonAPI-style { payload: { access_token } } body', async () => {
    const { fetch } = fakeFetch([
      {
        match: (u) => u === 'https://idp/token',
        reply: () => ({
          body: { payload: { token_type: 'Bearer', access_token: 'T4', expires_in: '600' } },
        }),
      },
    ])
    const s = authStrategy(
      {
        strategy: 'oauth2-client-credentials',
        tokenUrl: 'https://idp/token',
        clientId: 'id',
        clientSecret: 'sec',
      },
      { ...deps, fetch },
    )
    const out = await s.apply(req)
    expect(out.headers).toEqual({ authorization: 'Bearer T4' })
  })
  it('oauth2-client-credentials: a token response with no access_token throws AuthRequiredError listing its keys, never a value', async () => {
    const { fetch } = fakeFetch([
      {
        match: (u) => u === 'https://idp/token',
        reply: () => ({ body: { payload: null, errors: [{ message: 'Index: 1, Size: 1' }] } }),
      },
    ])
    const s = authStrategy(
      {
        strategy: 'oauth2-client-credentials',
        tokenUrl: 'https://idp/token',
        clientId: 'id',
        clientSecret: 'sec',
      },
      { ...deps, fetch },
    )
    const err: unknown = await s.apply(req).catch((e: unknown) => e)
    expect(err).toMatchObject({
      name: 'AuthRequiredError',
      message: 'token endpoint returned no access_token (fields: errors, payload)',
    })
    const instructions = (err as { instructions: string }).instructions
    expect(instructions).toContain('Check clientId/clientSecret/scope')
    expect(instructions).toContain('errors, payload')
    expect(instructions).not.toContain('Index: 1, Size: 1')
    expect((err as Error).message).not.toContain('Index: 1, Size: 1')
  })
})
