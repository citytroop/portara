import { describe, expect, it } from 'vitest'

import type { HttpRequest, HttpResponse } from '../src/http/request.js'

import { ConfigError, PaginationError } from '../src/errors.js'
import { jsonPath } from '../src/extract/jsonpath.js'
import { paginator } from '../src/pagination/paginator.js'

const base: HttpRequest = { method: 'GET', url: 'https://x/items', query: { a: '1' } }
const res = (body: unknown): HttpResponse => ({
  status: 200,
  headers: {},
  body: body as never,
  fetchedAt: '',
  fromCache: false,
})

describe('paginators', () => {
  it('none: one request', () => {
    const p = paginator(undefined, jsonPath)
    expect(p.first(base)).toEqual(base)
    expect(p.next(base, res([]), 0)).toBeUndefined()
  })
  it('page: increments until a short page', () => {
    const p = paginator({ strategy: 'page', size: 2 }, jsonPath)
    const r1 = p.first(base)
    expect(r1.query).toEqual({ a: '1', page: '1', per_page: '2' })
    const r2 = p.next(r1, res({}), 2)
    expect(r2?.query?.['page']).toBe('2')
    expect(p.next(r2 as HttpRequest, res({}), 1)).toBeUndefined()
  })
  it('page with stopAt: total-pages stops using totalPagesPath even on full pages', () => {
    const p = paginator(
      { strategy: 'page', size: 2, totalPagesPath: '$.meta.totalPages', stopAt: 'total-pages' },
      jsonPath,
    )
    const r1 = p.first(base)
    const r2 = p.next(r1, res({ meta: { totalPages: 3 } }), 2)
    expect(r2?.query?.['page']).toBe('2')
    const r3 = p.next(r2 as HttpRequest, res({ meta: { totalPages: 3 } }), 2)
    expect(r3?.query?.['page']).toBe('3')
    const r4 = p.next(r3 as HttpRequest, res({ meta: { totalPages: 3 } }), 2)
    expect(r4).toBeUndefined()
  })
  it('page with stopAt: total-pages accepts a numeric string total (APIs that stringify numbers)', () => {
    const p = paginator(
      { strategy: 'page', size: 2, totalPagesPath: '$.meta.totalPages', stopAt: 'total-pages' },
      jsonPath,
      'items',
    )
    const r1 = p.first(base)
    const r2 = p.next(r1, res({ meta: { totalPages: '2' } }), 2)
    expect(r2?.query?.['page']).toBe('2')
    expect(p.next(r2 as HttpRequest, res({ meta: { totalPages: '2' } }), 2)).toBeUndefined()
  })
  it('page with stopAt: total-pages fails closed when totalPagesPath resolves to nothing', () => {
    const p = paginator(
      { strategy: 'page', size: 2, totalPagesPath: '$.meta.totalPages', stopAt: 'total-pages' },
      jsonPath,
      'items',
    )
    const r1 = p.first(base)
    // A full page: falling back to short-page would silently ask for page 2 for ever.
    expect(() => p.next(r1, res({ meta: {} }), 2)).toThrow(PaginationError)
    expect(() => p.next(r1, res({ meta: {} }), 2)).toThrow(
      /totalPagesPath "\$\.meta\.totalPages" did not resolve to a number \(got nothing\)/,
    )
  })
  it('page with stopAt: total-pages fails closed on a non-numeric total', () => {
    const p = paginator(
      { strategy: 'page', size: 2, totalPagesPath: '$.meta.totalPages', stopAt: 'total-pages' },
      jsonPath,
      'items',
    )
    const r1 = p.first(base)
    expect(() => p.next(r1, res({ meta: { totalPages: 'two' } }), 2)).toThrow(
      /did not resolve to a number \(got "two"\)/,
    )
    expect(() => p.next(r1, res({ meta: { totalPages: 2.5 } }), 2)).toThrow(
      /did not resolve to a number \(got 2\.5\)/,
    )
  })
  it('page with stopAt: total-pages takes the first totalPagesPath candidate that resolves', () => {
    const totalPagesPath = ['$.payload.Meta.TotalPages', '$.Meta.TotalPages', '$.meta.totalPages']
    const p = paginator(
      { strategy: 'page', size: 2, totalPagesPath, stopAt: 'total-pages' },
      jsonPath,
      'items',
    )
    const r1 = p.first(base)
    // Wrapped in the gateway's envelope...
    expect(p.next(r1, res({ payload: { Meta: { TotalPages: 2 } } }), 2)?.query?.['page']).toBe('2')
    // ...and the documented spellings, which only later candidates match.
    expect(p.next(r1, res({ Meta: { TotalPages: 2 } }), 2)?.query?.['page']).toBe('2')
    expect(p.next(r1, res({ meta: { totalPages: 1 } }), 2)).toBeUndefined()
    // A candidate that resolves to something unusable does not end the walk:
    // the next candidate is tried.
    expect(
      p.next(r1, res({ payload: { Meta: { TotalPages: 'two' } }, meta: { totalPages: 2 } }), 2)
        ?.query?.['page'],
    ).toBe('2')
  })
  it('page with stopAt: total-pages names every candidate when none resolves to a number', () => {
    const totalPagesPath = ['$.payload.Meta.TotalPages', '$.meta.totalPages']
    const p = paginator(
      { strategy: 'page', size: 2, totalPagesPath, stopAt: 'total-pages' },
      jsonPath,
      'items',
    )
    const r1 = p.first(base)
    const next = (): unknown => p.next(r1, res({ meta: {} }), 2)
    expect(next).toThrow(PaginationError)
    for (const path of totalPagesPath) expect(next).toThrow(path)
  })
  it('page with stopAt: total-pages and an empty totalPagesPath list is a config error', () => {
    expect(() =>
      paginator(
        { strategy: 'page', size: 2, totalPagesPath: [], stopAt: 'total-pages' },
        jsonPath,
        'items',
      ),
    ).toThrow(ConfigError)
  })
  it('page with stopAt: total-pages and no totalPagesPath is a config error', () => {
    expect(() =>
      paginator({ strategy: 'page', size: 2, stopAt: 'total-pages' }, jsonPath, 'items'),
    ).toThrow(ConfigError)
  })
  it('page with an empty sizeParam sends no page-size parameter (OBIE v1 has none)', () => {
    const p = paginator(
      {
        strategy: 'page',
        param: 'page',
        sizeParam: '',
        size: 100,
        totalPagesPath: '$.meta.totalPages',
        stopAt: 'total-pages',
      },
      jsonPath,
    )
    const r1 = p.first(base)
    expect(r1.query).toEqual({ a: '1', page: '1' })
    const r2 = p.next(r1, res({ meta: { totalPages: 2 } }), 5)
    expect(r2?.query).toEqual({ a: '1', page: '2' })
    expect(p.next(r2 as HttpRequest, res({ meta: { totalPages: 2 } }), 2)).toBeUndefined()
  })

  it('offset: advances by size until a short page', () => {
    const p = paginator({ strategy: 'offset', size: 50 }, jsonPath)
    const r1 = p.first(base)
    expect(r1.query).toMatchObject({ offset: '0', limit: '50' })
    expect(p.next(r1, res({}), 50)?.query?.['offset']).toBe('50')
    expect(p.next(r1, res({}), 49)).toBeUndefined()
  })
  it('cursor / continuation-key: follows the token until it is absent', () => {
    const p = paginator({ strategy: 'continuation-key' }, jsonPath)
    const r1 = p.first(base)
    expect(r1.query).toEqual({ a: '1' })
    const r2 = p.next(r1, res({ transactions: [], continuation_key: 'K2' }), 0)
    expect(r2?.query).toEqual({ a: '1', continuation_key: 'K2' })
    expect(p.next(r2 as HttpRequest, res({ transactions: [] }), 0)).toBeUndefined()
    const c = paginator({ strategy: 'cursor', tokenPath: '$.meta.next', param: 'after' }, jsonPath)
    expect(c.next(base, res({ meta: { next: 'n1' } }), 3)?.query).toEqual({ a: '1', after: 'n1' })
  })
  it('last-record: full page → next request sets param from the last record; short page ends', () => {
    const p = paginator(
      {
        strategy: 'last-record',
        fieldPath: '$.created_at',
        param: 'to',
        sizeParam: 'count',
        size: 2,
      },
      jsonPath,
    )
    const r1 = p.first(base)
    expect(r1.query).toEqual({ a: '1', count: '2' })
    const r2 = p.next(r1, res([]), 2, { created_at: '2026-09-20T10:00:00Z' })
    expect(r2?.query).toEqual({ a: '1', count: '2', to: '2026-09-20T10:00:00Z' })
    expect(
      p.next(r2 as HttpRequest, res([]), 1, { created_at: '2026-09-19T10:00:00Z' }),
    ).toBeUndefined()
  })
})
