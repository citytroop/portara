import type { JsonValue } from '@portara-io/core'

import type { PaginationConfig } from '../config.js'
import type { HttpRequest } from '../http/request.js'
import type { Paginator } from './paginator.js'

import { ConfigError, PaginationError } from '../errors.js'

/**
 * A total-page count as the response reports it: a finite non-negative integer,
 * or the same integer written as a string (plenty of APIs stringify their
 * numbers). Anything else — a float, `"two"`, an object, nothing at all — is
 * not a page count and must not be guessed at.
 */
function totalPagesOf(value: JsonValue | undefined): number | undefined {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined
  if (typeof value === 'string' && value.trim() === '') return undefined
  const n = Number(value)
  return Number.isInteger(n) && n >= 0 ? n : undefined
}

export function pagePaginator(
  config: Extract<PaginationConfig, { strategy: 'page' }>,
  jsonPath: (json: JsonValue, path: string) => JsonValue[],
  streamId: string,
): Paginator {
  const param = config.param ?? 'page'
  const sizeParam = config.sizeParam ?? 'per_page'
  const size = config.size ?? 100
  const start = config.start ?? 1
  const stopAt = config.stopAt ?? 'short-page'
  // The candidate paths a total-pages count may live under, tried in order.
  const totalPagesPaths =
    config.totalPagesPath === undefined
      ? []
      : typeof config.totalPagesPath === 'string'
        ? [config.totalPagesPath]
        : config.totalPagesPath

  // Asking to stop at a total the config never says how to find would silently
  // become short-page paging: refuse it before the first request.
  if (stopAt === 'total-pages' && totalPagesPaths.length === 0) {
    throw new ConfigError(
      `pagination.stopAt is "total-pages" but no pagination.totalPagesPath is configured (stream "${streamId}")`,
    )
  }

  const pageOf = (req: HttpRequest): number => Number(req.query?.[param] ?? start)

  return {
    first(base) {
      return {
        ...base,
        query: {
          ...base.query,
          [param]: String(start),
          // An empty `sizeParam` means the API has no page-size parameter
          // (OBIE v1): send none, and let `size` only bound `short-page`.
          ...(sizeParam === '' ? {} : { [sizeParam]: String(size) }),
        },
      }
    },
    next(prev, res, pageRecords) {
      const current = pageOf(prev)
      if (stopAt === 'total-pages' && totalPagesPaths.length > 0) {
        let total: number | undefined
        let seen: JsonValue | undefined
        for (const path of totalPagesPaths) {
          const [raw] = jsonPath(res.body, path)
          if (seen === undefined) seen = raw
          total = totalPagesOf(raw)
          if (total !== undefined) break
        }
        // Fail closed: falling back to short-page here would either stop early
        // on an API whose last page is full, or walk pages for ever.
        if (total === undefined) {
          throw new PaginationError(
            streamId,
            `totalPagesPath ${totalPagesPaths.map((p) => `"${p}"`).join(', ')} did not resolve to a number (got ${
              seen === undefined ? 'nothing' : JSON.stringify(seen)
            })`,
          )
        }
        if (current >= total) return undefined
        return { ...prev, query: { ...prev.query, [param]: String(current + 1) } }
      }
      if (pageRecords < size) return undefined
      return { ...prev, query: { ...prev.query, [param]: String(current + 1) } }
    },
  }
}
