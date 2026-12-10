import type { JsonObject, JsonValue } from '@portara-io/core'

import type { RestRequestConfig } from '../config.js'
import type { HttpRequest } from '../http/request.js'

const lookup = (vars: JsonObject, path: string): JsonValue | undefined =>
  path
    .split('.')
    .reduce<JsonValue | undefined>(
      (v, k) =>
        v && typeof v === 'object' && !Array.isArray(v) ? (v as JsonObject)[k] : undefined,
      vars,
    )

/** `{{ a.b }}` path lookups into `vars`; returns undefined if any referenced variable is missing. */
export function renderTemplate(s: string, vars: JsonObject): string | undefined {
  let missing = false
  const out = s.replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g, (_, p: string) => {
    const v = lookup(vars, p)
    if (v === undefined || v === null) {
      missing = true
      return ''
    }
    return String(v)
  })
  return missing ? undefined : out
}

export function renderRequest(
  req: RestRequestConfig,
  baseUrl: string,
  vars: JsonObject,
): HttpRequest {
  const path = renderTemplate(req.path, vars)
  if (path === undefined)
    throw new Error(`request path "${req.path}" references a missing variable`)
  const url = new URL(
    path.replace(/^\//, ''),
    baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`,
  ).toString()

  const query: Record<string, string | string[]> = {}
  for (const [k, v] of Object.entries(req.query ?? {})) {
    if (Array.isArray(v)) {
      const rs = v.map((x) => renderTemplate(x, vars)).filter((x): x is string => x !== undefined)
      if (rs.length) query[k] = rs
    } else {
      const r = renderTemplate(v, vars)
      if (r !== undefined) query[k] = r
    }
  }

  const out: HttpRequest = { method: req.method ?? 'GET', url }
  if (Object.keys(query).length) out.query = query
  if (req.headers) out.headers = req.headers
  if (req.body !== undefined) out.body = req.body
  if (req.form !== undefined) out.form = req.form
  return out
}
