import type { JsonObject, JsonValue } from '@portara-io/core'

import { JSONPath } from 'jsonpath-plus'

import { ExtractionError } from '../errors.js'

export function jsonPath(json: JsonValue, path: string): JsonValue[] {
  // jsonpath-plus's overloaded `JSONPathCallable` type resolves `eval: false` fine on its own,
  // but confuses TS's overload picker when the options object is built through an intermediate
  // type alias; calling it directly with the literal keeps `eval: false` (never evaluate code).
  const result: unknown = JSONPath({ path, json: json as object, wrap: true, eval: false })
  return result as JsonValue[]
}

/** Strip a trailing `[*]` (or `[*].foo`-free) segment to get the parent container path. */
function parentPath(path: string): string | undefined {
  const m = /^(.*)\[\*\]$/.exec(path.trim())
  return m ? m[1] : undefined
}

/** `$.data[*]` selects each element explicitly; a single element that is itself an array must
 * stay one (invalid) record, never be flattened into many. Only a path that does NOT end in
 * `[*]` (e.g. `$.data`, `$`) may unwrap a single array match into its elements. */
const endsWithWildcard = (path: string): boolean => parentPath(path) !== undefined

/**
 * The records of one candidate path, or `undefined` when that path does not
 * resolve at all: nothing matched and its parent container is not an array.
 * A path that resolved but holds something that is not a record fails closed
 * here — a wrong shape under the right path is an error, not a miss.
 */
function recordsAt(body: JsonValue, path: string): JsonObject[] | undefined {
  const matches = jsonPath(body, path)
  if (matches.length === 0) {
    const parent = parentPath(path)
    if (parent !== undefined) {
      const parentMatches = jsonPath(body, parent)
      const first = parentMatches[0]
      if (parentMatches.length === 1 && Array.isArray(first) && first.length === 0) return []
    }
    return undefined
  }
  const first = matches[0]
  const rows =
    matches.length === 1 && Array.isArray(first) && !endsWithWildcard(path) ? first : matches
  return rows.map((r, i) => {
    if (r === null || typeof r !== 'object' || Array.isArray(r)) {
      throw new ExtractionError(path, `record ${i} is not an object`)
    }
    return r as JsonObject
  })
}

/**
 * The record array of a response body. `path` may be several candidate paths —
 * one API's own spellings, e.g. a body wrapped in a gateway envelope and the
 * bare body its documentation samples. They are tried in order and the first
 * that resolves (to records, or to an empty container — an empty page is an
 * answer) wins; when none does, the error names them all.
 */
export function extractRecords(body: JsonValue, path: string | string[]): JsonObject[] {
  const candidates = typeof path === 'string' ? [path] : path
  for (const candidate of candidates) {
    const rows = recordsAt(body, candidate)
    if (rows !== undefined) return rows
  }
  throw new ExtractionError(candidates.join(', '), 'resolved to nothing in the response body')
}
