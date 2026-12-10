import type { Paginator } from './paginator.js'

export function nonePaginator(): Paginator {
  return {
    first: (base) => base,
    next: () => undefined,
  }
}
