import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { classify, widen } from '../src/infer/lattice.js'
import {
  emptySummary,
  mergeSummary,
  observe,
  summarize,
  toJsonSchema,
} from '../src/infer/summary.js'

describe('classify', () => {
  it('lists every type a value satisfies, narrowest first', () => {
    expect(classify('42').types).toEqual(['integer', 'decimal', 'string'])
    expect(classify('4.20').types).toEqual(['decimal', 'string'])
    expect(classify('yes').types).toEqual(['boolean', 'string'])
    expect(classify('2025-01-05').types).toEqual(['date', 'datetime', 'string'])
    expect(classify('2025-01-05T10:00:00Z').types).toEqual(['datetime', 'string'])
    expect(classify('hello').types).toEqual(['string'])
    expect(classify(null).types).toEqual(['null'])
    expect(classify(7).types).toEqual(['integer', 'decimal', 'string'])
    expect(classify(7.5).types).toEqual(['decimal', 'string'])
    expect(classify(true).types).toEqual(['boolean', 'string'])
  })
  it('treats leading-zero and over-long digit strings as identifiers, never integers', () => {
    expect(classify('007').types).toEqual(['string'])
    expect(classify('0').types).toEqual(['integer', 'decimal', 'string'])
    expect(classify('-0').types).toEqual(['integer', 'decimal', 'string'])
    expect(classify('1234567890123456').types).toEqual(['string'])
    expect(classify('123456789012345').types).toEqual(['integer', 'decimal', 'string'])
  })
  it('reports every date pattern that fits', () => {
    expect(classify('05/01/2025').datePatterns).toEqual(['dd/MM/yyyy', 'MM/dd/yyyy'])
    expect(classify('25/01/2025').datePatterns).toEqual(['dd/MM/yyyy'])
    expect(classify('2025-01-05').datePatterns).toEqual(['yyyy-MM-dd'])
  })
})

describe('widen', () => {
  it('follows the lattice and falls to string across branches', () => {
    expect(widen('integer', 'decimal')).toBe('decimal')
    expect(widen('date', 'datetime')).toBe('datetime')
    expect(widen('integer', 'date')).toBe('string')
    expect(widen('null', 'integer')).toBe('integer')
    expect(widen('boolean', 'integer')).toBe('string')
  })
})

describe('summaries', () => {
  it('type is the narrowest type every value satisfies; dominant and confidence describe outliers', () => {
    const s = emptySummary()
    for (const v of ['1', '2', '3', 'N/A', null]) observe(s, v)
    expect(summarize(s)).toEqual({
      type: 'string',
      dominant: 'integer',
      confidence: 0.75,
      ambiguous: false,
      patterns: [],
    })
  })
  it('flags ambiguous date patterns', () => {
    const s = emptySummary()
    for (const v of ['05/01/2025', '06/02/2025']) observe(s, v)
    expect(summarize(s)).toMatchObject({
      type: 'date',
      ambiguous: true,
      patterns: ['MM/dd/yyyy', 'dd/MM/yyyy'],
    })
    observe(s, '25/01/2025')
    expect(summarize(s)).toMatchObject({ type: 'date', ambiguous: false, patterns: ['dd/MM/yyyy'] })
  })
  it('an all-null column is null with confidence 1', () => {
    const s = emptySummary()
    observe(s, null)
    expect(summarize(s)).toMatchObject({ type: 'null', dominant: 'null', confidence: 1 })
  })
  it('merge is associative, commutative and has emptySummary as identity', () => {
    const value = fc.oneof(
      fc.constant(null),
      fc.integer().map(String),
      fc.double({ noNaN: true, noDefaultInfinity: true }).map(String),
      fc.constantFrom('yes', 'no', 'x', '2025-01-05', '05/01/2025'),
    )
    const summary = fc.array(value, { maxLength: 20 }).map((vs) => {
      const s = emptySummary()
      for (const v of vs) observe(s, v)
      return s
    })
    fc.assert(
      fc.property(summary, summary, summary, (a, b, c) => {
        expect(mergeSummary(mergeSummary(a, b), c)).toEqual(mergeSummary(a, mergeSummary(b, c)))
        expect(mergeSummary(a, b)).toEqual(mergeSummary(b, a))
        expect(mergeSummary(a, emptySummary())).toEqual(a)
      }),
    )
  })
  it('renders a JSON Schema with x-portara annotations and declared fields as declared', () => {
    const amount = emptySummary()
    for (const v of ['1.5', '2', null]) observe(amount, v)
    const id = emptySummary()
    observe(id, '7')
    const schema = toJsonSchema({ amount, id }, { id: { type: 'integer' } })
    expect(schema).toEqual({
      type: 'object',
      properties: {
        amount: {
          type: ['string', 'null'],
          format: 'decimal',
          'x-portara': { dominant: 'decimal', confidence: 1, count: 3, nulls: 1, ambiguous: false },
        },
        id: { type: 'integer' },
      },
    })
  })
})
