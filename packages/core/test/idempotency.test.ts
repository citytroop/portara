import { describe, expect, it } from 'vitest'

import {
  contentHashKey,
  MissingKeyFieldError,
  naturalKey,
  newBatchId,
  newRunId,
  sha256Hex,
} from '../src/index.js'

describe('sha256Hex', () => {
  it('matches a known digest', () => {
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
  })
})

describe('contentHashKey', () => {
  it('is 64 lowercase hex chars', () => {
    expect(contentHashKey({ a: 1 }, 'tx')).toMatch(/^[0-9a-f]{64}$/)
  })

  it('ignores field order', () => {
    expect(contentHashKey({ a: 1, b: 2 }, 'tx')).toBe(contentHashKey({ b: 2, a: 1 }, 'tx'))
  })

  it('differs per stream for the same payload', () => {
    expect(contentHashKey({ a: 1 }, 'tx')).not.toBe(contentHashKey({ a: 1 }, 'balances'))
  })

  it('differs when the payload changes', () => {
    expect(contentHashKey({ a: 1 }, 'tx')).not.toBe(contentHashKey({ a: 2 }, 'tx'))
  })

  it('separates repeated identical records by occurrence counter', () => {
    const first = contentHashKey({ a: 1 }, 'tx')
    expect(contentHashKey({ a: 1 }, 'tx', 0)).toBe(first)
    expect(contentHashKey({ a: 1 }, 'tx', 1)).not.toBe(first)
    expect(contentHashKey({ a: 1 }, 'tx', 1)).toBe(contentHashKey({ a: 1 }, 'tx', 1))
  })

  it('does not collide with a natural key of the same values', () => {
    expect(contentHashKey({ id: 'x' }, 'tx')).not.toBe(naturalKey({ id: 'x' }, 'tx', ['id']))
  })
})

describe('naturalKey', () => {
  it('is stable for the same key field values regardless of other fields', () => {
    expect(naturalKey({ id: 7, name: 'a' }, 'tx', ['id'])).toBe(
      naturalKey({ id: 7, name: 'b' }, 'tx', ['id']),
    )
  })

  it('is order-sensitive across fields, as declared', () => {
    expect(naturalKey({ a: 'x', b: 'y' }, 'tx', ['a', 'b'])).not.toBe(
      naturalKey({ a: 'x', b: 'y' }, 'tx', ['b', 'a']),
    )
  })

  it('distinguishes ("ab","c") from ("a","bc")', () => {
    expect(naturalKey({ a: 'ab', b: 'c' }, 'tx', ['a', 'b'])).not.toBe(
      naturalKey({ a: 'a', b: 'bc' }, 'tx', ['a', 'b']),
    )
  })

  it('throws MissingKeyFieldError when a key field is null or absent', () => {
    expect(() => naturalKey({ id: null }, 'tx', ['id'])).toThrow(MissingKeyFieldError)
    expect(() => naturalKey({}, 'tx', ['id'])).toThrow(/id/)
  })
})

describe('ids', () => {
  it('generates 26-char ULIDs that sort by time', () => {
    const a = newRunId()
    const b = newBatchId()
    expect(a).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/)
    expect(b).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/)
    expect(a <= b).toBe(true)
  })
})
