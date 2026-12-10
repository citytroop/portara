import type { JsonValue } from '@portara-io/core'

import type { Paginator } from './paginator.js'

/** Shared by `cursor` and `continuation-key`: an opaque token read from the response body and sent as a query param; stops when absent. */
export function tokenPaginator(
  config: { tokenPath: string; param: string },
  jsonPath: (json: JsonValue, path: string) => JsonValue[],
): Paginator {
  const { tokenPath, param } = config
  return {
    first: (base) => base,
    next(prev, res) {
      const [tok] = jsonPath(res.body, tokenPath)
      if (tok === undefined || tok === null || tok === '') return undefined
      return { ...prev, query: { ...prev.query, [param]: String(tok) } }
    },
  }
}
