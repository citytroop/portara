import { describe, expect, it } from 'vitest'

import { ExtractionError } from '../src/errors.js'
import { extractRecords, jsonPath } from '../src/extract/jsonpath.js'
import { renderRequest, renderTemplate } from '../src/extract/template.js'

/** The candidate spellings of one record array, most specific first. */
const CANDIDATES = ['$.payload.Data.Account[*]', '$.Data.Account[*]', '$.data.account[*]']

describe('jsonPath / extractRecords', () => {
  it('returns matches as an array', () => {
    expect(jsonPath({ a: { b: 1 } }, '$.a.b')).toEqual([1])
    expect(jsonPath({ a: {} }, '$.a.b')).toEqual([])
  })
  it('extracts records via $.data[*] and via $.data alike', () => {
    const body = { data: [{ id: 1 }, { id: 2 }] }
    expect(extractRecords(body, '$.data[*]')).toEqual([{ id: 1 }, { id: 2 }])
    expect(extractRecords(body, '$.data')).toEqual([{ id: 1 }, { id: 2 }])
    expect(extractRecords({ data: [] }, '$.data[*]')).toEqual([])
    expect(extractRecords([{ id: 1 }], '$')).toEqual([{ id: 1 }])
  })
  it('fails closed on a non-object record or a missing path', () => {
    expect(() => extractRecords({ data: [1, 2] }, '$.data[*]')).toThrow(/records path/)
    expect(() => extractRecords({ nope: [] }, '$.data')).toThrow(/resolved to nothing/)
  })
  it('takes the first candidate path that resolves, and falls back to the next', () => {
    // The shapes one gateway answers with: wrapped in an envelope, bare, or the
    // lower-cased spelling its own documentation samples.
    expect(extractRecords({ payload: { Data: { Account: [{ id: 1 }] } } }, CANDIDATES)).toEqual([
      { id: 1 },
    ])
    expect(extractRecords({ Data: { Account: [{ id: 2 }] } }, CANDIDATES)).toEqual([{ id: 2 }])
    expect(extractRecords({ data: { account: [{ id: 3 }] } }, CANDIDATES)).toEqual([{ id: 3 }])
  })
  it('stops at the first candidate whose container is an empty array: an empty page is an answer', () => {
    const body = { payload: { Data: { Account: [] } }, data: { account: [{ id: 3 }] } }
    expect(extractRecords(body, CANDIDATES)).toEqual([])
  })
  it('names every candidate when none of them resolves', () => {
    const extract = (): unknown => extractRecords({ nope: [] }, CANDIDATES)
    expect(extract).toThrow(ExtractionError)
    for (const path of CANDIDATES) expect(extract).toThrow(path)
    expect(extract).toThrow(/resolved to nothing/)
  })
  it('never flattens a single element that is itself an array: it fails closed as one invalid record', () => {
    expect(() => extractRecords({ data: [[{ id: 1 }, { id: 2 }]] }, '$.data[*]')).toThrow(
      /record 0 is not an object/,
    )
    expect(() => extractRecords({ data: [[{ id: 1 }]] }, '$.data')).toThrow(
      /record 0 is not an object/,
    )
  })
})

describe('templates', () => {
  it('renders {{ path }} and returns undefined for a missing variable', () => {
    expect(renderTemplate('from={{ window.from }}', { window: { from: '2026-01-01' } })).toBe(
      'from=2026-01-01',
    )
    expect(renderTemplate('{{ window.from }}', { window: {} })).toBeUndefined()
    expect(renderTemplate('plain', {})).toBe('plain')
  })
  it('renders a request: joins baseUrl+path, drops unrenderable query params', () => {
    const r = renderRequest(
      {
        path: '/accounts/{{ partition.uid }}/transactions',
        query: { date_from: '{{ window.from }}', x: '1' },
      },
      'https://api/',
      { partition: { uid: 'u1' }, window: {} },
    )
    expect(r).toEqual({
      method: 'GET',
      url: 'https://api/accounts/u1/transactions',
      query: { x: '1' },
    })
  })
  it('joins a base URL that already has a path segment', () => {
    expect(renderRequest({ path: '/items' }, 'https://api/v1', {}).url).toBe('https://api/v1/items')
    expect(renderRequest({ path: 'items' }, 'https://api/v1/', {}).url).toBe('https://api/v1/items')
  })
})
