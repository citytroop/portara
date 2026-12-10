import type { ErrorClass } from '@portara-io/core'

import type { HttpRequest } from './http/request.js'

/** Form fields and query parameters that carry credentials: assertions, tokens, secrets, passwords. */
const SECRET_FIELD = /secret|assertion|token|password/i

const REDACTED = '[redacted]'

/**
 * A URL as a log line may carry it: the value of every query parameter whose
 * name looks like a credential replaced by `***`; the path is left alone. A
 * URL that cannot be parsed is returned as is.
 */
export function defaultRedactUrl(url: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return url
  }
  let changed = false
  for (const name of new Set(parsed.searchParams.keys())) {
    if (!SECRET_FIELD.test(name)) continue
    parsed.searchParams.set(name, '***')
    changed = true
  }
  // `URLSearchParams` percent-encodes `*`; keep the marker readable.
  return changed ? parsed.toString().replace(/%2A%2A%2A/g, '***') : url
}

/**
 * The request as an error may carry it: form *and* query credentials replaced
 * by `[redacted]`. An HttpError travels into logs, `--json` output and
 * exception rows; a token endpoint's form holds the client assertion and the
 * refresh token, and some providers' code exchange passes `client_secret` in the
 * query string. Headers were never kept here in the first place.
 */
function withoutSecrets(request: HttpRequest): HttpRequest {
  const out = { ...request }
  if (request.form !== undefined) {
    const form: Record<string, string> = {}
    for (const [field, value] of Object.entries(request.form)) {
      form[field] = SECRET_FIELD.test(field) ? REDACTED : value
    }
    out.form = form
  }
  if (request.query !== undefined) {
    const query: Record<string, string | string[]> = {}
    for (const [field, value] of Object.entries(request.query)) {
      const secret = SECRET_FIELD.test(field)
      query[field] = Array.isArray(value)
        ? value.map((v) => (secret ? REDACTED : v))
        : secret
          ? REDACTED
          : value
    }
    out.query = query
  }
  return out
}

export class HttpError extends Error {
  /** The failed request, with any form credentials redacted. */
  readonly request: HttpRequest

  constructor(
    public readonly status: number,
    public readonly errorClass: ErrorClass,
    request: HttpRequest,
    public readonly bodyText: string,
  ) {
    super(
      `HTTP ${status} ${request.method} ${request.url}${bodyText ? `: ${bodyText.slice(0, 200)}` : ''}`,
    )
    this.name = 'HttpError'
    this.request = withoutSecrets(request)
  }
}

/** Consent/credentials missing or expired: the caller must run `portara auth`; never retried. */
export class AuthRequiredError extends Error {
  constructor(
    message: string,
    public readonly instructions: string,
  ) {
    super(message)
    this.name = 'AuthRequiredError'
  }
}

export class BudgetExhaustedError extends Error {
  constructor(
    public readonly bucket: string,
    public readonly limit: number,
    public readonly resetsAt: string,
  ) {
    super(
      `daily call budget exhausted for "${bucket}" (${limit}/${limit}); resets at ${resetsAt}. Use cache mode "replay" to work offline.`,
    )
    this.name = 'BudgetExhaustedError'
  }
}

export class ReplayMissError extends Error {
  /** The missed request, with its form and query credentials redacted. */
  readonly request: HttpRequest

  constructor(
    public readonly key: string,
    request: HttpRequest,
  ) {
    super(
      `cache mode is replay but no cached response exists for ${request.method} ${request.url} (key ${key.slice(0, 12)}…)`,
    )
    this.name = 'ReplayMissError'
    this.request = withoutSecrets(request)
  }
}

export class ExtractionError extends Error {
  constructor(
    public readonly path: string,
    detail: string,
  ) {
    super(`records path "${path}": ${detail}`)
    this.name = 'ExtractionError'
  }
}

/** The engine's YAML asks for something this engine cannot do. Never retried. */
export class ConfigError extends Error {
  readonly errorClass: ErrorClass = 'terminal'

  constructor(message: string) {
    super(message)
    this.name = 'ConfigError'
  }
}

/** Pagination did not terminate: a repeated request, or more pages than the ceiling. */
export class PaginationError extends Error {
  readonly errorClass: ErrorClass = 'terminal'

  constructor(
    public readonly streamId: string,
    detail: string,
  ) {
    super(`stream "${streamId}": ${detail}`)
    this.name = 'PaginationError'
  }
}
