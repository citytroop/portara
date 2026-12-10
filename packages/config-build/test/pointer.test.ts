import type { JsonObject } from '@portara-io/core'

import { describe, expect, it } from 'vitest'

import { getAt, joinPointer, setAt, splitPointer } from '../src/pointer.js'

describe('JSON pointers', () => {
  it('splits and joins with RFC 6901 escapes', () => {
    expect(splitPointer('')).toEqual([])
    expect(splitPointer('/a/Amount~1Fee/x~0y')).toEqual(['a', 'Amount/Fee', 'x~y'])
    expect(joinPointer(['source', 'fields', 'Amount/Fee'])).toBe('/source/fields/Amount~1Fee')
  })
  it('reads and writes nested values, creating objects on the way', () => {
    const doc: JsonObject = {}
    setAt(doc, '/source/fields/Amount~1Fee/type', 'decimal')
    expect(doc).toEqual({ source: { fields: { 'Amount/Fee': { type: 'decimal' } } } })
    expect(getAt(doc, '/source/fields/Amount~1Fee/type')).toBe('decimal')
    expect(getAt(doc, '/nope')).toBeUndefined()
  })
  it('indexes arrays by number and appends with -', () => {
    const doc: JsonObject = { streams: [{ name: 'a' }] }
    setAt(doc, '/streams/1/name', 'b')
    setAt(doc, '/streams/-', { name: 'c' })
    expect(doc['streams']).toEqual([{ name: 'a' }, { name: 'b' }, { name: 'c' }])
    expect(getAt(doc, '/streams/2/name')).toBe('c')
  })
  it('creates an array when the next segment is numeric', () => {
    const doc: JsonObject = {}
    setAt(doc, '/options/columns/0/name', 'id')
    expect(doc).toEqual({ options: { columns: [{ name: 'id' }] } })
  })
})
