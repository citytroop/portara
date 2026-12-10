import type { RowMeta } from '@portara-io/core'

import { describe, expect, it } from 'vitest'

import { compileExpression, ExpressionCompileError } from '../src/expression.js'

const meta: RowMeta = {
  idempotencyKey: 'k',
  sourceId: 's',
  streamId: 'main',
  runId: 'r',
  batchId: 'b',
  ordinal: 0,
  extractedAt: '2026-01-01T00:00:00.000Z',
}
const evl = (src: string, payload: Record<string, unknown>) =>
  compileExpression(src).evaluate(payload as never, meta)

describe('expressions', () => {
  it('evaluates fields, helpers and comparisons', () => {
    expect(evl('amount + fee', { amount: 1, fee: 2 })).toBe(3)
    expect(evl("merchant|lower|contains('tesco')", { merchant: 'TESCO Athens' })).toBe(true)
    expect(evl('number(amount) < 0', { amount: '-12.30' })).toBe(true)
    expect(evl("status == 'booked' ? 1 : 0", { status: 'booked' })).toBe(1)
  })
  it('reaches awkward field names through payload[...]', () => {
    expect(evl("payload['Amount GBP']", { 'Amount GBP': 5 })).toBe(5)
    expect(evl("payload['Amount/Fee']", { 'Amount/Fee': 7 })).toBe(7)
  })
  it('exposes meta read-only-by-convention', () => {
    expect(evl('meta.streamId', {})).toBe('main')
  })
  it('a missing field yields undefined, not a crash', () => {
    expect(evl('fee', { amount: 1 })).toBeUndefined()
    expect(evl('amount + fee', { amount: 1 })).toBeUndefined() // NaN → undefined
  })
  it('rejects prototype-reaching expressions at compile', () => {
    for (const src of ['constructor', "payload['x'].__proto__", 'a.prototype.b']) {
      expect(() => compileExpression(src)).toThrow(ExpressionCompileError)
    }
  })
  it('matches allows only the i flag', () => {
    expect(evl("merchant|matches('^tes', 'i')", { merchant: 'TESCO' })).toBe(true)
    expect(() => evl("merchant|matches('a', 'g')", { merchant: 'x' })).toThrow()
  })
  it('non-JSON results become undefined', () => {
    expect(evl('1/0', {})).toBeUndefined() // Infinity
  })
  it('is deterministic', () => {
    const e = compileExpression('merchant|upper')
    expect(e.evaluate({ merchant: 'a' } as never, meta)).toBe(
      e.evaluate({ merchant: 'a' } as never, meta),
    )
  })
  it('wraps syntax errors as ExpressionCompileError', () => {
    expect(() => compileExpression('1 +')).toThrow(ExpressionCompileError)
  })
  it('a bad nested value voids the whole result', () => {
    expect(evl('[1, 1/0]', {})).toBeUndefined()
  })
  it('reserved names win over payload fields', () => {
    expect(evl('meta.streamId', { meta: 'x' })).toBe('main')
  })
  it('helpers are null tolerant', () => {
    expect(evl('missing|lower', {})).toBeUndefined()
    expect(evl('missing|length', { missing: null })).toBeUndefined()
  })
  it('supports the function form', () => {
    expect(evl('lower(merchant)', { merchant: 'ABC' })).toBe('abc')
  })
  it('matches works with empty or omitted flags', () => {
    expect(evl("merchant|matches('^te', '')", { merchant: 'test' })).toBe(true)
    expect(evl("merchant|matches('^te')", { merchant: 'test' })).toBe(true)
  })
  it('computed access does not leak prototype members', () => {
    expect(evl("payload['con'+'structor']", {})).toBeUndefined()
  })
})
