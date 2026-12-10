import { describe, expect, it } from 'vitest'

import { SchemaBuilder, SchemaConflictError, toJsonSchema } from '../src/index.js'

const build = (rows: object[], header?: object) => {
  const b = new SchemaBuilder()
  for (const r of rows) b.observe(r as never)
  return b.finish(header as never)
}
const kinds = (s: ReturnType<typeof build>) =>
  Object.fromEntries(s.columns.map((c) => [c.name, c.kind]))

describe('SchemaBuilder', () => {
  it('derives kinds per the spec table', () => {
    expect(kinds(build([{ a: 1, b: 1.5, c: 'x', d: true, e: { k: 1 }, f: [1] }]))).toEqual({
      a: 'integer',
      b: 'number',
      c: 'string',
      d: 'boolean',
      e: 'json',
      f: 'json',
    })
  })
  it('widens, never narrows: integer→number→string; boolean∪integer→string', () => {
    expect(kinds(build([{ a: 1 }, { a: 1.5 }]))).toEqual({ a: 'number' })
    expect(kinds(build([{ a: 1 }, { a: 1.5 }, { a: 'x' }]))).toEqual({ a: 'string' })
    expect(kinds(build([{ a: true }, { a: 2 }]))).toEqual({ a: 'string' })
  })
  it('nulls and absent fields leave the kind to other rows', () => {
    expect(kinds(build([{ a: null }, { a: 7 }, {}]))).toEqual({ a: 'integer' })
  })
  it('a field that is scalar in one row and object in another is a conflict', () => {
    expect(() => build([{ a: 1 }, { a: { b: 2 } }])).toThrow(SchemaConflictError)
  })
  it('date-time comes only from the header schema', () => {
    const header = { type: 'object', properties: { ts: { type: 'string', format: 'date-time' } } }
    expect(kinds(build([{ ts: '2026-01-01T00:00:00Z' }], header))).toEqual({ ts: 'timestamp' })
    expect(kinds(build([{ ts: '2026-01-01T00:00:00Z' }]))).toEqual({ ts: 'string' })
  })
  it('rejects _portara_key and case-colliding names', () => {
    expect(() => build([{ _portara_key: 'x' }])).toThrow(SchemaConflictError)
    expect(() => build([{ Amount: 1, amount: 2 }])).toThrow(SchemaConflictError)
  })
  it('header-only columns are appended; observed order is preserved', () => {
    const header = { type: 'object', properties: { z: { type: 'integer' }, b: { type: 'string' } } }
    expect(build([{ b: 'x', a: 1 }], header).columns.map((c) => c.name)).toEqual(['b', 'a', 'z'])
  })
  it('toJsonSchema emits columnSchemaOf shapes', () => {
    const js = toJsonSchema(build([{ a: 1, e: {} }])) as { properties: Record<string, unknown> }
    expect(js.properties['a']).toEqual({ type: 'integer' })
    expect(js.properties['e']).toEqual({ type: ['object', 'array'] })
  })
  it('rejects empty and over-long names', () => {
    expect(() => build([{ '': 1 }])).toThrow(SchemaConflictError)
    expect(() => build([{ ['x'.repeat(64)]: 1 }])).toThrow(SchemaConflictError)
    expect(() => build([{ ['x'.repeat(63)]: 1 }])).not.toThrow()
  })
  it('handles prototype-like field names as plain columns', () => {
    expect(kinds(build([{ constructor: 1, toString: 'x', valueOf: true }]))).toEqual({
      constructor: 'integer',
      toString: 'string',
      valueOf: 'boolean',
    })
    const row = JSON.parse('{"__proto__": 1.5, "a": 1}') as object
    expect(kinds(build([row]))).toEqual({ a: 'integer', ['__proto__']: 'number' })
  })
  it('a null-only column defaults to string', () => {
    expect(kinds(build([{ a: null }, { a: null }]))).toEqual({ a: 'string' })
  })
  it('header-only columns take their kind from the header', () => {
    const header = {
      type: 'object',
      properties: { z: { type: 'integer' }, t: { type: 'string', format: 'date-time' } },
    }
    expect(kinds(build([{ a: 1 }], header))).toEqual({ a: 'integer', t: 'timestamp', z: 'integer' })
  })
})
