import { describe, expect, it } from 'vitest'

import { answerSchema, checkAnswerShape, parseTaxonomy } from '../src/index.js'

const SPEC = `
- Expenses:
    - Entertainment
    - Travel: [Flights, Hotels, Local transport]
    - Software services
- Cash inflows:
    - Client payments
    - Funding or money transfer
`

describe('answerSchema', () => {
  it('closed mode enumerates the taxonomy names per level and allows null detail', () => {
    const s = answerSchema(parseTaxonomy(SPEC)) as any
    const item = s.properties.answers.items
    expect(item.additionalProperties).toBe(false)
    expect([...item.required].sort()).toEqual([
      'category',
      'categoryDetail',
      'categoryGroup',
      'confidence',
      'flags',
      'index',
      'note',
    ])
    expect(item.properties.categoryGroup.enum).toEqual(['Expenses', 'Cash inflows'])
    expect(item.properties.categoryDetail.anyOf).toEqual([
      { enum: ['Flights', 'Hotels', 'Local transport'] },
      { type: 'null' },
    ])
    expect(item.properties.flags.items.enum).toEqual(['needs-review'])
  })
  it('enumerates exactly the flag names it is given', () => {
    const s = answerSchema(undefined, ['urgent', 'needs-review']) as any
    expect(s.properties.answers.items.properties.flags.items.enum).toEqual([
      'urgent',
      'needs-review',
    ])
  })
  it('open mode uses plain strings and carries no numeric constraints anywhere', () => {
    const s = JSON.stringify(answerSchema(undefined))
    expect(s).not.toMatch(/minimum|maximum|minLength|maxLength/)
    expect(JSON.parse(s).properties.answers.items.properties.categoryGroup).toEqual({
      type: 'string',
    })
  })
  it('closed mode with no details anywhere allows only a null detail', () => {
    const s = answerSchema(parseTaxonomy('- G:\n    - C\n')) as any
    expect(s.properties.answers.items.properties.categoryDetail).toEqual({ type: 'null' })
  })
})

describe('checkAnswerShape', () => {
  const ok = {
    index: 0,
    categoryGroup: 'a',
    category: 'b',
    categoryDetail: null,
    confidence: 0.5,
    note: '',
    flags: [],
  }
  it('names the first wrong field', () => {
    expect(checkAnswerShape(ok)).toBeUndefined()
    expect(checkAnswerShape({ ...ok, confidence: 'high' })).toBe('confidence is not a number')
    expect(checkAnswerShape({ ...ok, flags: ['odd'] })).toBe(
      'flag "odd" is not one of needs-review',
    )
    expect(checkAnswerShape({ ...ok, flags: ['needs-review'] })).toBeUndefined()
    expect(checkAnswerShape({ ...ok, flags: ['odd'] }, ['odd', 'needs-review'])).toBeUndefined()
    expect(checkAnswerShape({ ...ok, flags: ['fee'] }, ['odd', 'needs-review'])).toBe(
      'flag "fee" is not one of odd, needs-review',
    )
  })
  it('rejects a confidence outside 0..1 and accepts both bounds', () => {
    expect(checkAnswerShape({ ...ok, confidence: 1.7 })).toBe(
      'confidence 1.7 is not between 0 and 1',
    )
    expect(checkAnswerShape({ ...ok, confidence: -0.1 })).toBe(
      'confidence -0.1 is not between 0 and 1',
    )
    expect(checkAnswerShape({ ...ok, confidence: Number.NaN })).toBe('confidence is not a number')
    expect(checkAnswerShape({ ...ok, confidence: 0 })).toBeUndefined()
    expect(checkAnswerShape({ ...ok, confidence: 1 })).toBeUndefined()
  })
  it('rejects a non-object, a bad index, and a bad detail', () => {
    expect(checkAnswerShape(null)).toBe('answer is not an object')
    expect(checkAnswerShape({ ...ok, index: -1 })).toBe('index is not an integer >= 0')
    expect(checkAnswerShape({ ...ok, index: 1.5 })).toBe('index is not an integer >= 0')
    expect(checkAnswerShape({ ...ok, categoryDetail: 3 })).toBe(
      'categoryDetail is not a string or null',
    )
    expect(checkAnswerShape({ ...ok, flags: 'fee' })).toBe('flags is not an array')
  })
})
