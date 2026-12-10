import type { JsonObject, JsonValue } from '@portara-io/core'

import type { PaginationConfig } from '../config.js'
import type { Paginator } from './paginator.js'

/** A full page sets `param` to `fieldPath` of the last record on the next request. */
export function lastRecordPaginator(
  config: Extract<PaginationConfig, { strategy: 'last-record' }>,
  jsonPath: (json: JsonValue, path: string) => JsonValue[],
): Paginator {
  const { fieldPath, param, sizeParam, size } = config
  return {
    first(base) {
      return { ...base, query: { ...base.query, [sizeParam]: String(size) } }
    },
    next(prev, _res, pageRecords, lastRecord?: JsonObject) {
      if (pageRecords < size || !lastRecord) return undefined
      const [v] = jsonPath(lastRecord, fieldPath)
      if (v === undefined || v === null) return undefined
      return { ...prev, query: { ...prev.query, [param]: String(v) } }
    },
  }
}
