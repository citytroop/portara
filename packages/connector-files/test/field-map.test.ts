import type { JsonObject } from '@portara-io/core'

import { describe, expect, it } from 'vitest'

import type { RawRecord } from '../src/plan.js'

import { compileFieldMap } from '../src/map/compile.js'

const raw = (values: JsonObject): RawRecord => ({
  values,
  file: { name: 'f.csv', path: '/f.csv', size: 0, mtime: '', hash: '' },
  row: 3,
})
const run = (map: unknown, rec: JsonObject, sparse = false): unknown =>
  compileFieldMap(map as never, { sparse })(rec, raw(rec))
const reason = (map: unknown, rec: JsonObject): unknown =>
  (run(map, rec) as { reason?: string }).reason

describe('compileFieldMap', () => {
  it('from: a bare name or { from }, text trimmed, blank text null, a list reaches a nested value', () => {
    expect(run({ a: 'X', b: { from: 'Y' } }, { X: '  hi ', Y: ' ' })).toEqual({ a: 'hi', b: null })
    expect(run({ a: { from: ['c', 'd'] } }, { c: { d: 5 } })).toEqual({ a: 5 })
  })
  it('const: text, numbers and booleans, including falsy ones', () => {
    expect(run({ a: { const: 'k' }, b: { const: 0 }, c: { const: false } }, {})).toEqual({
      a: 'k',
      b: 0,
      c: false,
    })
  })
  it('negate: decimals as strings, numbers, zero stays zero, null stays null', () => {
    expect(
      run(
        { a: { negate: 'X' }, b: { negate: 'Y' }, c: { negate: 'Z' }, d: { negate: 'N' } },
        { X: '12.30', Y: -2, Z: '0.00', N: null },
      ),
    ).toEqual({ a: '-12.30', b: 2, c: '0.00', d: null })
  })
  it('negate: anything that is not a number or a decimal rejects the row, naming the output field', () => {
    expect(run({ a: { negate: 'X' } }, { X: 'abc' })).toEqual({
      file: 'f.csv',
      row: 3,
      column: 'a',
      reason: 'negate needs a number or a decimal',
    })
  })
  it('negate when: flips for a negative indicator, keeps for a positive one, rejects anything else', () => {
    const map = { amt: { negate: 'A', when: 'I', negative: ['D', 'DBIT'], positive: ['C'] } }
    expect(run(map, { A: '5.00', I: 'D' })).toEqual({ amt: '-5.00' })
    expect(run(map, { A: '5.00', I: ' C ' })).toEqual({ amt: '5.00' })
    expect(run(map, { A: null, I: 'X' })).toEqual({ amt: null })
    expect(reason(map, { A: '5.00', I: 'X' })).toBe(
      'the sign indicator is neither negative nor positive',
    )
    expect(reason(map, { A: '5.00', I: null })).toBe(
      'the sign indicator is neither negative nor positive',
    )
    expect(reason(map, { A: 'abc', I: 'C' })).toBe('negate needs a number or a decimal')
  })
  it('concat: joins as text, skips nulls, a bare string is a column and fixed text is a const', () => {
    expect(
      run(
        {
          n: { concat: ['F', 'L'], separator: ' ' },
          m: { concat: ['F', { const: ', ' }, 'Q'] },
          z: { concat: ['L', 'L'] },
        },
        { F: 'Ada', L: null, Q: 7 },
      ),
    ).toEqual({ n: 'Ada', m: 'Ada, 7', z: null })
  })
  it('lookup: table value, default for no match and for null, a row failure without a default', () => {
    const withDefault = {
      s: { lookup: 'S', table: { A: 'active', '1': true }, default: 'unknown' },
    }
    expect(run(withDefault, { S: 'A' })).toEqual({ s: 'active' })
    expect(run(withDefault, { S: 1 })).toEqual({ s: true })
    expect(run(withDefault, { S: 'Q' })).toEqual({ s: 'unknown' })
    expect(run(withDefault, { S: null })).toEqual({ s: 'unknown' })
    const bare = { s: { lookup: 'S', table: { A: 'x' } } }
    expect(run(bare, { S: null })).toEqual({ s: null })
    expect(reason(bare, { S: 'Q' })).toBe('lookup has no entry for this value and no default')
  })
  it('capture: one group, null when there is no match, a row failure on a non-text value', () => {
    expect(
      run(
        {
          c: { capture: 'A', pattern: '^-(\\d+)$' },
          d: { capture: 'B', pattern: '^-(\\d+)$' },
          e: { capture: 'A', pattern: '^(-)(\\d+)$', group: 2 },
        },
        { A: '-12345', B: 'none' },
      ),
    ).toEqual({ c: '12345', d: null, e: '12345' })
    expect(reason({ c: { capture: 'A', pattern: 'x', group: 0 } }, { A: 5 })).toBe(
      'capture needs text',
    )
  })
  it('first: the first value that is not null; operations nest', () => {
    expect(run({ a: { first: ['C', { negate: 'D' }] } }, { C: null, D: '4.00' })).toEqual({
      a: '-4.00',
    })
    expect(run({ a: { first: ['C', 'D'] } }, { C: null, D: null })).toEqual({ a: null })
  })
  it('required: a null result rejects the row', () => {
    expect(reason({ a: { from: 'X', required: true } }, { X: ' ' })).toBe('required value is null')
  })
  it('a missing column rejects the row, unless optional or the format is sparse', () => {
    expect(reason({ a: 'Missing' }, { X: 1 })).toBe('mapped column "Missing" is not in the record')
    expect(run({ a: { from: 'Missing', optional: true } }, { X: 1 })).toEqual({ a: null })
    expect(run({ a: 'Missing' }, { X: 1 }, true)).toEqual({ a: null })
  })
  it('a column with the name of an inherited property is not in the record unless the record has it', () => {
    expect(reason({ a: 'toString' }, { X: 1 })).toBe(
      'mapped column "toString" is not in the record',
    )
    expect(reason({ a: 'constructor' }, { X: 1 })).toBe(
      'mapped column "constructor" is not in the record',
    )
    expect(run({ a: { from: 'toString', optional: true } }, { X: 1 })).toEqual({ a: null })
    expect(run({ a: 'toString' }, { X: 1 }, true)).toEqual({ a: null })
    expect(run({ a: 'toString' }, { toString: 'yes' })).toEqual({ a: 'yes' })
  })
  it('a dot in an output name builds a nested object; nulls are written as null', () => {
    expect(
      run({ 'address.town': 'T', 'address.zip': 'Z', id: 'I' }, { T: 'Athens', Z: null, I: 1 }),
    ).toEqual({ address: { town: 'Athens', zip: null }, id: 1 })
  })
  it.each([
    ['an empty map', {}],
    ['a number as expression', { a: 5 }],
    ['an empty column name', { a: '' }],
    ['no operation', { a: {} }],
    ['two operations', { a: { from: 'x', const: 1 } }],
    ['an option of another operation', { a: { from: 'x', pattern: 'y' } }],
    ['a bad regular expression', { a: { capture: 'x', pattern: '(' } }],
    ['a group the pattern does not have', { a: { capture: 'x', pattern: 'a', group: 1 } }],
    ['an empty concat', { a: { concat: [] } }],
    ['negative without when', { a: { negate: 'x', negative: ['D'] } }],
    ['when without positive', { a: { negate: 'x', when: 'i', negative: ['D'] } }],
    [
      'a value both negative and positive',
      { a: { negate: 'x', when: 'i', negative: ['D'], positive: ['D'] } },
    ],
    ['a field and its own child', { a: 'x', 'a.b': 'y' }],
    ['an empty name segment', { 'a..b': 'x' }],
    ['lookup without a table', { a: { lookup: 'x' } }],
    ['a null const', { a: { const: null } }],
    ['an unknown nested operation', { a: { first: [{ nope: 1 }] } }],
    ['a __proto__ segment', { '__proto__.polluted': 'x', id: 'i' }],
    ['a nested __proto__ segment', { 'a.__proto__.polluted': 'x' }],
    ['a constructor segment', { 'constructor.prototype.zz': 'x' }],
    ['a nested constructor segment', { 'a.constructor': 'x' }],
    ['a prototype segment', { prototype: 'x' }],
    ['a nested prototype segment', { 'a.prototype.b': 'x' }],
  ])('ConfigError before any file is read: %s', (_name, map) => {
    expect(() => compileFieldMap(map as never, { sparse: false })).toThrowError(
      expect.objectContaining({ name: 'ConfigError' }),
    )
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined()
    expect(({} as Record<string, unknown>)['zz']).toBeUndefined()
  })
})
