import type { PaginationConfig } from '../config.js'
import type { HttpRequest } from '../http/request.js'
import type { Paginator } from './paginator.js'

export function offsetPaginator(
  config: Extract<PaginationConfig, { strategy: 'offset' }>,
): Paginator {
  const param = config.param ?? 'offset'
  const sizeParam = config.sizeParam ?? 'limit'
  const size = config.size ?? 100

  const offsetOf = (req: HttpRequest): number => Number(req.query?.[param] ?? 0)

  return {
    first(base) {
      return { ...base, query: { ...base.query, [param]: '0', [sizeParam]: String(size) } }
    },
    next(prev, _res, pageRecords) {
      if (pageRecords < size) return undefined
      const next = offsetOf(prev) + size
      return { ...prev, query: { ...prev.query, [param]: String(next) } }
    },
  }
}
