import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { canonicalize, canonicalJson } from '../src/index.js'

describe('canonicalize', () => {
  it('sorts object keys recursively', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}')
  })

  it('keeps array order', () => {
    expect(canonicalJson([3, 1, 2])).toBe('[3,1,2]')
  })

  it('drops undefined properties', () => {
    expect(canonicalJson({ a: 1, b: undefined })).toBe('{"a":1}')
  })

  it('serializes Date as ISO string and bigint as decimal string', () => {
    expect(canonicalize({ d: new Date('2026-09-23T10:00:00.000Z'), n: 10n })).toEqual({
      d: '2026-09-23T10:00:00.000Z',
      n: '10',
    })
  })

  it('turns NaN and Infinity into null', () => {
    expect(canonicalize([NaN, Infinity, -Infinity])).toEqual([null, null, null])
  })

  it('is invariant to key insertion order (property)', () => {
    const shuffled = (obj: Record<string, unknown>): Record<string, unknown> => {
      const keys = Object.keys(obj)
      for (let i = keys.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))
        ;[keys[i], keys[j]] = [keys[j]!, keys[i]!]
      }
      return Object.fromEntries(keys.map((k) => [k, obj[k]]))
    }
    fc.assert(
      fc.property(fc.dictionary(fc.string(), fc.jsonValue()), (obj) => {
        expect(canonicalJson(shuffled(obj))).toBe(canonicalJson(obj))
      }),
    )
  })
})
