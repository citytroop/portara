import type { AuthConfig } from '../config.js'
import type { AuthDeps, AuthStrategy } from './strategy.js'

import { AuthRequiredError } from '../errors.js'

/** A conservative access-token lifetime (5 minutes), used when a response omits/misreports `expires_in`. */
const DEFAULT_EXPIRES_IN_SECONDS = 300

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

export function oauth2ClientCredentialsStrategy(
  c: Extract<AuthConfig, { strategy: 'oauth2-client-credentials' }>,
  deps: AuthDeps,
): AuthStrategy {
  let cached: { token: string; expiresAt: number } | undefined
  let inFlight: Promise<{ token: string; expiresAt: number }> | undefined

  async function fetchToken(): Promise<{ token: string; expiresAt: number }> {
    const credentials = c.credentials ?? 'basic'
    const form = new URLSearchParams({ grant_type: 'client_credentials' })
    if (c.scope) form.set('scope', c.scope)
    if (c.audience) form.set('audience', c.audience)
    if (credentials === 'body') {
      form.set('client_id', c.clientId)
      form.set('client_secret', c.clientSecret)
    }
    const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' }
    if (credentials === 'basic') {
      headers['authorization'] =
        `Basic ${Buffer.from(`${c.clientId}:${c.clientSecret}`).toString('base64')}`
    }
    const res = await deps.fetch(c.tokenUrl, { method: 'POST', headers, body: form.toString() })
    const raw: unknown = await res.json().catch(() => undefined)
    // Some gateways wrap the body as
    // { payload, errors }; unwrap only when the top level carries no
    // access_token of its own, so an unwrapped response still works.
    const body: Record<string, unknown> =
      isRecord(raw) && typeof raw['access_token'] !== 'string' && isRecord(raw['payload'])
        ? raw['payload']
        : isRecord(raw)
          ? raw
          : {}
    // A token-endpoint error can arrive at HTTP 200 (some sandboxes answer
    // a malformed refresh with 200 { error, error_description }), so the body
    // is checked for an `error` field before trusting the status code.
    const bodyError = body['error']
    if (typeof bodyError === 'string' && bodyError !== '') {
      const description = body['error_description']
      throw new AuthRequiredError(
        `token endpoint error: ${bodyError}: ${typeof description === 'string' ? description : ''}`,
        'Check clientId/clientSecret/scope.',
      )
    }
    if (!res.ok) {
      throw new AuthRequiredError(
        `token endpoint returned ${res.status}`,
        'Check clientId/clientSecret/scope.',
      )
    }
    const accessToken = body['access_token']
    if (typeof accessToken !== 'string' || accessToken === '') {
      throw new AuthRequiredError(
        `token endpoint returned no access_token (fields: ${Object.keys(body).sort().join(', ')})`,
        `Check clientId/clientSecret/scope; the response body had keys: ${Object.keys(body).sort().join(', ')}`,
      )
    }
    const rawExpiresIn = body['expires_in']
    const expiresIn =
      typeof rawExpiresIn === 'number'
        ? rawExpiresIn
        : typeof rawExpiresIn === 'string' && rawExpiresIn.trim() !== ''
          ? Number(rawExpiresIn)
          : NaN
    // expires_in may arrive as a number or a numeric string; anything
    // missing, non-numeric or non-positive falls back to the documented
    // 300s lifetime rather than producing an already-expired or NaN token.
    const expiresInSeconds =
      Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : DEFAULT_EXPIRES_IN_SECONDS
    // Renew this long before expiry: the lesser of 60s and 10% of the token's
    // own lifetime. A fixed 60s margin against a short-lived token (some
    // gateways issue well under a minute) would make it expire at issue.
    const marginSeconds = Math.min(60, Math.floor(expiresInSeconds / 10))
    return {
      token: accessToken,
      expiresAt: deps.now().getTime() + (expiresInSeconds - marginSeconds) * 1000,
    }
  }

  async function getToken(): Promise<string> {
    if (cached && cached.expiresAt > deps.now().getTime()) return cached.token
    if (!inFlight) {
      inFlight = fetchToken().finally(() => {
        inFlight = undefined
      })
    }
    cached = await inFlight
    return cached.token
  }

  return {
    async apply(req) {
      const token = await getToken()
      return { ...req, headers: { ...req.headers, authorization: `Bearer ${token}` } }
    },
  }
}
