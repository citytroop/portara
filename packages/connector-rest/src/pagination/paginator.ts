import type { JsonObject, JsonValue } from '@portara-io/core'

import type { PaginationConfig } from '../config.js'
import type { HttpRequest, HttpResponse } from '../http/request.js'

import { lastRecordPaginator } from './last-record.js'
import { nonePaginator } from './none.js'
import { offsetPaginator } from './offset.js'
import { pagePaginator } from './page.js'
import { tokenPaginator } from './token.js'

/** Hard ceiling on pages per stream read, enforced by the reader (Task 8). */
export const MAX_PAGES = 10_000

export interface Paginator {
  first(base: HttpRequest): HttpRequest
  /** `lastRecord` is the last raw record of the page; only `last-record` uses it. */
  next(
    prev: HttpRequest,
    res: HttpResponse,
    pageRecords: number,
    lastRecord?: JsonObject,
  ): HttpRequest | undefined
}

export function paginator(
  config: PaginationConfig | undefined,
  jsonPath: (json: JsonValue, path: string) => JsonValue[],
  /** The stream being paged; only used to name the stream in errors. */
  streamId = '',
): Paginator {
  switch (config?.strategy) {
    case undefined:
    case 'none':
      return nonePaginator()
    case 'page':
      return pagePaginator(config, jsonPath, streamId)
    case 'offset':
      return offsetPaginator(config)
    case 'cursor':
      return tokenPaginator({ tokenPath: config.tokenPath, param: config.param }, jsonPath)
    case 'continuation-key':
      return tokenPaginator(
        {
          tokenPath: config.tokenPath ?? '$.continuation_key',
          param: config.param ?? 'continuation_key',
        },
        jsonPath,
      )
    case 'last-record':
      return lastRecordPaginator(config, jsonPath)
  }
}
