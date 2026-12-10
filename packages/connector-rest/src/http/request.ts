import { canonicalJson, type JsonValue, sha256Hex } from '@portara-io/core'

export interface HttpRequest {
  method: 'GET' | 'POST'
  url: string
  query?: Record<string, string | string[]>
  headers?: Record<string, string>
  body?: JsonValue
  /** Form-encoded body, sent as application/x-www-form-urlencoded. Mutually exclusive with `body`. */
  form?: Record<string, string>
}

export interface HttpResponse {
  status: number
  headers: Record<string, string>
  body: JsonValue
  fetchedAt: string
  fromCache: boolean
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>

/** Cache/replay identity of a request: method, url, query, body and form — never headers (auth lives there). */
export function requestKey(req: HttpRequest): string {
  return sha256Hex(
    canonicalJson({
      method: req.method,
      url: req.url,
      query: req.query ?? {},
      body: req.body ?? null,
      form: req.form ?? null,
    }),
  )
}

/**
 * Percent-encode a query value the way `encodeURIComponent` does, then restore the
 * RFC 3986 query-safe characters `:` `,` `@` `/` that `URLSearchParams`/`encodeURIComponent`
 * over-encode. `+` `&` `=` `#` `%` and space stay encoded.
 */
function encodeQueryValue(v: string): string {
  return encodeURIComponent(v)
    .replace(/%3A/gi, ':')
    .replace(/%2C/gi, ',')
    .replace(/%40/gi, '@')
    .replace(/%2F/gi, '/')
}

export function toUrl(req: HttpRequest): string {
  const u = new URL(req.url)
  const parts: string[] = []
  const existing = u.search.startsWith('?') ? u.search.slice(1) : u.search
  if (existing) parts.push(existing)
  for (const [k, v] of Object.entries(req.query ?? {})) {
    const key = encodeURIComponent(k)
    const values = Array.isArray(v) ? v : [v]
    for (const x of values) parts.push(`${key}=${encodeQueryValue(x)}`)
  }
  const query = parts.length > 0 ? `?${parts.join('&')}` : ''
  return `${u.origin}${u.pathname}${query}${u.hash}`
}
