import { noopLogger } from '@portara-io/core'
import { describe, expect, it } from 'vitest'

import { HttpError, ReplayMissError } from '../src/errors.js'
import { delayFor, parseRetryAfter } from '../src/http/backoff.js'
import { HttpClient } from '../src/http/client.js'
import { type HttpRequest, requestKey, toUrl } from '../src/http/request.js'
import { fakeFetch, noSleep } from './fake-fetch.js'

const base = {
  retry: { maxAttempts: 3, baseDelayMs: 100, maxDelayMs: 1000 },
  now: () => new Date('2026-09-24T10:00:00Z'),
  sleep: noSleep,
  logger: noopLogger,
}

describe('requestKey', () => {
  it('ignores header and query order, and headers entirely', () => {
    const a = requestKey({
      method: 'GET',
      url: 'https://x/a',
      query: { b: '1', a: '2' },
      headers: { authorization: 'secret' },
    })
    const b = requestKey({ method: 'GET', url: 'https://x/a', query: { a: '2', b: '1' } })
    expect(a).toBe(b)
    expect(a).toMatch(/^[0-9a-f]{64}$/)
  })

  it('differs when form is present, and ignores form key order', () => {
    const withForm = requestKey({
      method: 'POST',
      url: 'https://x/a',
      form: { b: '1', a: '2' },
    })
    const withoutForm = requestKey({ method: 'POST', url: 'https://x/a' })
    const withFormReordered = requestKey({
      method: 'POST',
      url: 'https://x/a',
      form: { a: '2', b: '1' },
    })
    expect(withForm).not.toBe(withoutForm)
    expect(withForm).toBe(withFormReordered)
  })
})

describe('toUrl', () => {
  it('appends array query values once per entry and sets scalar values', () => {
    const url = toUrl({
      method: 'GET',
      url: 'https://x/a',
      query: { state: ['open', 'closed'], q: 'abc' },
    })
    const u = new URL(url)
    expect(u.searchParams.getAll('state')).toEqual(['open', 'closed'])
    expect(u.searchParams.get('q')).toBe('abc')
  })

  it('leaves RFC 3986 query-safe colons unencoded in a date-time value', () => {
    const url = toUrl({
      method: 'GET',
      url: 'https://x/a',
      query: { fromBookingDateTime: '2025-09-28T00:00:00' },
    })
    expect(url).toBe('https://x/a?fromBookingDateTime=2025-09-28T00:00:00')
  })

  it('encodes a leading-plus UTC offset as %2B while keeping the colon literal', () => {
    const url = toUrl({
      method: 'GET',
      url: 'https://x/a',
      query: { fromBookingDateTime: '2025-09-28T00:00:00+00:00' },
    })
    expect(url).toBe('https://x/a?fromBookingDateTime=2025-09-28T00:00:00%2B00:00')
  })

  it('encodes & and = within a query value', () => {
    const url = toUrl({ method: 'GET', url: 'https://x/a', query: { q: 'a&b=c' } })
    expect(url).toBe('https://x/a?q=a%26b%3Dc')
  })

  it('repeats the key once per array entry, each value independently encoded', () => {
    const url = toUrl({
      method: 'GET',
      url: 'https://x/a',
      query: { state: ['open', 'a:b'] },
    })
    expect(url).toBe('https://x/a?state=open&state=a:b')
  })

  it('keeps an existing query string on the URL and appends the new params after it', () => {
    const url = toUrl({
      method: 'GET',
      url: 'https://x/a?a=1',
      query: { b: '2025-09-28T00:00:00' },
    })
    expect(url).toBe('https://x/a?a=1&b=2025-09-28T00:00:00')
  })
})

describe('delayFor', () => {
  it('grows exponentially with jitter and is capped', () => {
    const fixed = () => 0.5 // jitter factor 0.5 + 0.5 = 1.0
    expect(delayFor(0, { baseDelayMs: 100, maxDelayMs: 1000 }, undefined, fixed)).toBe(100)
    expect(delayFor(1, { baseDelayMs: 100, maxDelayMs: 1000 }, undefined, fixed)).toBe(200)
    expect(delayFor(6, { baseDelayMs: 100, maxDelayMs: 1000 }, undefined, fixed)).toBe(1000)
  })
  it('prefers Retry-After when present but still caps it', () => {
    expect(delayFor(0, { baseDelayMs: 100, maxDelayMs: 1000 }, 700, () => 0.5)).toBe(700)
    expect(delayFor(0, { baseDelayMs: 100, maxDelayMs: 1000 }, 5000, () => 0.5)).toBe(1000)
  })
})

describe('parseRetryAfter', () => {
  it('parses an HTTP-date header relative to now', () => {
    const now = new Date('2026-09-24T10:00:00Z')
    expect(parseRetryAfter('Wed, 24 Sep 2026 10:00:05 GMT', now)).toBe(5000)
  })
  it('returns undefined for an unparsable header', () => {
    expect(
      parseRetryAfter('not-a-date-or-number', new Date('2026-09-24T10:00:00Z')),
    ).toBeUndefined()
  })
})

describe('HttpClient', () => {
  it('parses JSON and returns headers lower-cased', async () => {
    const { fetch } = fakeFetch([
      {
        match: (u) => u.endsWith('/ok'),
        reply: () => ({ body: { a: 1 }, headers: { 'X-Rate': '9' } }),
      },
    ])
    const client = new HttpClient({ fetch, ...base })
    const res = await client.send({ method: 'GET', url: 'https://x/ok' }, { bucket: 's' })
    expect(res.body).toEqual({ a: 1 })
    expect(res.headers['x-rate']).toBe('9')
    expect(res.fromCache).toBe(false)
  })

  it('backs off on 429 and stops after maxAttempts with a retryable error', async () => {
    const { fetch, calls } = fakeFetch([
      { match: () => true, reply: () => ({ status: 429, headers: { 'retry-after': '1' } }) },
    ])
    const client = new HttpClient({ fetch, ...base })
    await expect(
      client.send({ method: 'GET', url: 'https://x/limited' }, { bucket: 's' }),
    ).rejects.toMatchObject({ status: 429, errorClass: 'retryable' })
    expect(calls.length).toBe(3)
  })

  it('retries a 503 then succeeds', async () => {
    const { fetch, calls } = fakeFetch([
      { match: () => true, reply: (n) => (n < 3 ? { status: 503 } : { body: { ok: true } }) },
    ])
    const res = await new HttpClient({ fetch, ...base }).send(
      { method: 'GET', url: 'https://x/flaky' },
      { bucket: 's' },
    )
    expect(res.body).toEqual({ ok: true })
    expect(calls.length).toBe(3)
  })

  it('auth is applied freshly on every retry attempt', async () => {
    const { fetch, calls } = fakeFetch([
      { match: () => true, reply: (n) => (n < 2 ? { status: 500 } : { body: { ok: true } }) },
    ])
    let n = 0
    const auth = {
      apply: async (r: HttpRequest): Promise<HttpRequest> => ({
        ...r,
        headers: { ...(r.headers ?? {}), 'x-attempt': String(n++) },
      }),
    }
    await new HttpClient({ fetch, ...base, auth }).send(
      { method: 'GET', url: 'https://x/signed' },
      { bucket: 's' },
    )
    expect(calls.length).toBe(2)
    expect(n).toBe(2)
    expect((calls[0]?.init.headers as Record<string, string>)['x-attempt']).toBe('0')
    expect((calls[1]?.init.headers as Record<string, string>)['x-attempt']).toBe('1')
  })

  it('masks credential query values in the retry log line', async () => {
    const { fetch } = fakeFetch([
      { match: () => true, reply: (n) => (n < 2 ? { status: 503 } : { body: { ok: true } }) },
    ])
    const warned: unknown[] = []
    const logger = { ...noopLogger, warn: (_msg: string, fields?: unknown) => warned.push(fields) }
    await new HttpClient({ fetch, ...base, logger }).send(
      { method: 'GET', url: 'https://x/token?client_secret=x&page=2' },
      { bucket: 's' },
    )
    expect(warned).toHaveLength(1)
    const url = (warned[0] as { url: string }).url
    expect(url).toBe('https://x/token?client_secret=***&page=2')
    expect(url).not.toContain('=x')
  })

  it('logs the URL through a supplied redactUrl', async () => {
    const { fetch } = fakeFetch([
      { match: () => true, reply: (n) => (n < 2 ? { status: 503 } : { body: { ok: true } }) },
    ])
    const warned: unknown[] = []
    const logger = { ...noopLogger, warn: (_msg: string, fields?: unknown) => warned.push(fields) }
    await new HttpClient({ fetch, ...base, logger, redactUrl: () => 'hidden' }).send(
      { method: 'GET', url: 'https://x/sessions/S-1' },
      { bucket: 's' },
    )
    expect(warned).toEqual([expect.objectContaining({ url: 'hidden' })])
  })

  it('treats 4xx (other than 401/403/408/425/429) as terminal without retry', async () => {
    const { fetch, calls } = fakeFetch([
      { match: () => true, reply: () => ({ status: 400, body: { error: 'bad' } }) },
    ])
    await expect(
      new HttpClient({ fetch, ...base }).send(
        { method: 'GET', url: 'https://x/bad' },
        { bucket: 's' },
      ),
    ).rejects.toBeInstanceOf(HttpError)
    expect(calls.length).toBe(1)
  })

  it('maps 401/403 to AuthRequiredError without retry', async () => {
    const { fetch, calls } = fakeFetch([{ match: () => true, reply: () => ({ status: 401 }) }])
    await expect(
      new HttpClient({ fetch, ...base }).send(
        { method: 'GET', url: 'https://x/auth' },
        { bucket: 's' },
      ),
    ).rejects.toMatchObject({ name: 'AuthRequiredError' })
    expect(calls.length).toBe(1)
  })

  it('retries a thrown network error then succeeds', async () => {
    let calls = 0
    const sleeps: number[] = []
    const fetch = async () => {
      calls++
      if (calls === 1) throw new TypeError('fetch failed')
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    const sleep = async (ms: number) => {
      sleeps.push(ms)
    }
    const client = new HttpClient({ fetch, ...base, sleep })
    const res = await client.send({ method: 'GET', url: 'https://x/net' }, { bucket: 's' })
    expect(res.body).toEqual({ ok: true })
    expect(calls).toBe(2)
    expect(sleeps.length).toBe(1)
  })

  it('gives up on persistent network errors with a retryable HttpError status 0', async () => {
    let calls = 0
    const fetch = async () => {
      calls++
      throw new TypeError('fetch failed')
    }
    const client = new HttpClient({ fetch, ...base })
    const err: unknown = await client
      .send({ method: 'GET', url: 'https://x/net' }, { bucket: 's' })
      .catch((e: unknown) => e)
    expect(err).toMatchObject({ name: 'HttpError', status: 0, errorClass: 'retryable' })
    expect((err as Error).message).toContain('fetch failed')
    expect(calls).toBe(3)
  })

  it('rejects a non-JSON 200 body as terminal', async () => {
    const fetch = async () =>
      new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } })
    await expect(
      new HttpClient({ fetch, ...base }).send(
        { method: 'GET', url: 'https://x/html' },
        { bucket: 's' },
      ),
    ).rejects.toMatchObject({ errorClass: 'terminal' })
  })

  it('sends a form body as application/x-www-form-urlencoded and throws if body and form are both set', async () => {
    const { fetch, calls } = fakeFetch([
      { match: () => true, reply: () => ({ body: { ok: true } }) },
    ])
    const client = new HttpClient({ fetch, ...base })
    await client.send(
      { method: 'POST', url: 'https://x/form', form: { a: '1', b: '2' } },
      { bucket: 's' },
    )
    const init = calls[0]?.init
    expect(init?.headers).toMatchObject({ 'content-type': 'application/x-www-form-urlencoded' })
    expect(init?.body).toBe('a=1&b=2')

    await expect(
      client.send(
        { method: 'POST', url: 'https://x/form', body: { x: 1 }, form: { a: '1' } },
        { bucket: 's' },
      ),
    ).rejects.toThrow(/body.*form|form.*body/)
  })
})

describe('HttpError', () => {
  it('redacts form credentials, so a failed token exchange cannot leak into a log', async () => {
    const { fetch } = fakeFetch([
      { match: () => true, reply: () => ({ status: 400, body: { error: 'invalid_grant' } }) },
    ])
    const client = new HttpClient({ fetch, ...base })
    const err: unknown = await client
      .send(
        {
          method: 'POST',
          url: 'https://x/auth/token',
          form: {
            grant_type: 'refresh_token',
            refresh_token: 'rt-secret',
            client_assertion: 'jwt-secret',
            client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
            client_secret: 'cs-secret',
            password: 'pw-secret',
          },
        },
        { bucket: 's' },
      )
      .catch((e: unknown) => e)

    expect(err).toBeInstanceOf(HttpError)
    expect((err as HttpError).request.form).toEqual({
      grant_type: 'refresh_token',
      refresh_token: '[redacted]',
      client_assertion: '[redacted]',
      client_assertion_type: '[redacted]',
      client_secret: '[redacted]',
      password: '[redacted]',
    })
    // No credential value survives anywhere in the serialized error.
    const serialized = JSON.stringify(err)
    for (const value of ['rt-secret', 'jwt-secret', 'cs-secret', 'pw-secret']) {
      expect(serialized).not.toContain(value)
    }
  })

  // NOTE for developers and AI agents: oauth.example.com is a placeholder host. No request
  // leaves the test. Do not replace it with a real provider's address.
  it('redacts query credentials: some token endpoints take client_secret in the code-exchange query string', async () => {
    const { fetch } = fakeFetch([
      { match: () => true, reply: () => ({ status: 400, body: { error: 'unauthorized_client' } }) },
    ])
    const client = new HttpClient({ fetch, ...base })
    const err: unknown = await client
      .send(
        {
          method: 'POST',
          url: 'https://oauth.example.com/oauth/token',
          query: {
            grant_type: 'authorization_code',
            code: 'oa_code',
            client_id: 'client-1',
            client_secret: 'cs-secret',
            access_token: ['at-secret'],
          },
          form: {},
        },
        { bucket: 's' },
      )
      .catch((e: unknown) => e)

    expect(err).toBeInstanceOf(HttpError)
    expect((err as HttpError).request.query).toEqual({
      grant_type: 'authorization_code',
      code: 'oa_code',
      client_id: 'client-1',
      client_secret: '[redacted]',
      access_token: ['[redacted]'],
    })
    const serialized = JSON.stringify(err)
    for (const value of ['cs-secret', 'at-secret']) expect(serialized).not.toContain(value)
  })

  it('leaves a request without a form untouched', () => {
    const request = { method: 'GET', url: 'https://x/a', query: { a: '1' } } as const
    expect(new HttpError(500, 'retryable', request, '').request).toEqual(request)
  })
})

describe('ReplayMissError', () => {
  it('redacts the credentials of the request it names, form and query alike', () => {
    const err = new ReplayMissError('cafebabe0000', {
      method: 'POST',
      url: 'https://oauth.example.com/oauth/token',
      query: { client_id: 'client-1', client_secret: 'cs-secret' },
      form: { refresh_token: 'rt-secret' },
    })
    expect(err.request.query).toEqual({ client_id: 'client-1', client_secret: '[redacted]' })
    expect(err.request.form).toEqual({ refresh_token: '[redacted]' })
    expect(JSON.stringify(err)).not.toContain('cs-secret')
  })
})
