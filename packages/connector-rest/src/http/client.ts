import type { JsonValue, Logger } from '@portara-io/core'

import type { AuthStrategy } from '../auth/strategy.js'

import { AuthRequiredError, defaultRedactUrl, HttpError } from '../errors.js'
import { delayFor, parseRetryAfter } from './backoff.js'
import {
  type FetchLike,
  type HttpRequest,
  type HttpResponse,
  requestKey,
  toUrl,
} from './request.js'

/** What Task 3's disk cache exposes to the client. */
export interface CacheLike {
  get(key: string, req: HttpRequest): Promise<HttpResponse | undefined>
  put(key: string, req: HttpRequest, res: HttpResponse): Promise<void>
}

/** What Task 4's rate limiter exposes to the client. */
export interface LimiterLike {
  acquire(bucket: string): Promise<void>
}

export interface HttpClientDeps {
  fetch: FetchLike
  retry: { maxAttempts: number; baseDelayMs: number; maxDelayMs: number }
  now: () => Date
  sleep: (ms: number) => Promise<void>
  logger: Logger
  cache?: CacheLike
  limiter?: LimiterLike
  auth?: AuthStrategy
  random?: () => number
  /**
   * How a URL appears in a log line. Default `defaultRedactUrl` (credential
   * query values masked); a profile whose paths carry an identifier that must
   * not be logged (a consent or session id) supplies its own.
   */
  redactUrl?: (url: string) => string
}

const RETRYABLE = new Set([408, 425, 429, 500, 502, 503, 504])

export class HttpClient {
  constructor(private readonly d: HttpClientDeps) {}

  /** cache lookup (unauthenticated key) → budget → auth → fetch with retry → cache store. */
  async send(req: HttpRequest, opts: { bucket: string }): Promise<HttpResponse> {
    if (req.body !== undefined && req.form !== undefined) {
      throw new Error('HttpRequest.body and HttpRequest.form are mutually exclusive')
    }
    const key = requestKey(req)
    const cached = await this.d.cache?.get(key, req)
    if (cached) return cached
    await this.d.limiter?.acquire(opts.bucket)
    const res = await this.fetchWithRetry(req)
    await this.d.cache?.put(key, req, res)
    return res
  }

  /**
   * Auth is applied per attempt, always to the original `unauthed` request, so a
   * timestamped signature is fresh on every retry. Errors and the cache key use `unauthed`.
   */
  private async fetchWithRetry(unauthed: HttpRequest): Promise<HttpResponse> {
    const { maxAttempts } = this.d.retry
    for (let attempt = 0; ; attempt++) {
      // outside the try: an auth failure must not be retried as a network error
      const authed = this.d.auth ? await this.d.auth.apply(unauthed) : unauthed
      let r: Response
      try {
        r = await this.d.fetch(toUrl(authed), {
          method: authed.method,
          headers: {
            accept: 'application/json',
            ...(authed.body !== undefined ? { 'content-type': 'application/json' } : {}),
            ...(authed.form !== undefined
              ? { 'content-type': 'application/x-www-form-urlencoded' }
              : {}),
            ...(authed.headers ?? {}),
          },
          ...(authed.body !== undefined ? { body: JSON.stringify(authed.body) } : {}),
          ...(authed.form !== undefined
            ? { body: new URLSearchParams(authed.form).toString() }
            : {}),
        })
      } catch (err) {
        if (attempt + 1 >= maxAttempts)
          throw new HttpError(0, 'retryable', unauthed, (err as Error).message)
        await this.d.sleep(delayFor(attempt, this.d.retry, undefined, this.d.random))
        continue
      }
      const headers: Record<string, string> = {}
      r.headers.forEach((v, k) => {
        headers[k.toLowerCase()] = v
      })
      const text = await r.text()
      if (r.status === 401 || r.status === 403) {
        throw new AuthRequiredError(
          `HTTP ${r.status} from ${unauthed.url}`,
          'Credentials were rejected. Check the auth block; for engines with an interactive consent step run `portara auth <pipeline.yml>`.',
        )
      }
      if (RETRYABLE.has(r.status)) {
        if (attempt + 1 >= maxAttempts) throw new HttpError(r.status, 'retryable', unauthed, text)
        const wait = delayFor(
          attempt,
          this.d.retry,
          parseRetryAfter(headers['retry-after'], this.d.now()),
          this.d.random,
        )
        this.d.logger.warn('http retry', {
          status: r.status,
          attempt,
          waitMs: wait,
          url: (this.d.redactUrl ?? defaultRedactUrl)(unauthed.url),
        })
        await this.d.sleep(wait)
        continue
      }
      if (r.status >= 400) throw new HttpError(r.status, 'terminal', unauthed, text)
      let body: JsonValue
      try {
        body = text === '' ? null : (JSON.parse(text) as JsonValue)
      } catch {
        throw new HttpError(
          r.status,
          'terminal',
          unauthed,
          `response is not JSON: ${text.slice(0, 80)}`,
        )
      }
      return {
        status: r.status,
        headers,
        body,
        fetchedAt: this.d.now().toISOString(),
        fromCache: false,
      }
    }
  }
}
