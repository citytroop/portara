import { describe, expect, it } from 'vitest'

import type { FileRef, RawRecord } from '../src/plan.js'

import { applyFields, convert } from '../src/fields/parse.js'

const file: FileRef = { name: 'f', path: '/f', size: 0, mtime: 'm', hash: 'h' }
const rec = (values: RawRecord['values']): RawRecord => ({ values, file, row: 2 })

describe('applyFields', () => {
  it('types declared columns and passes the rest through', () => {
    const r = applyFields(
      rec({ id: '007', amt: '1.234,50', when: '05/01/2025', ok: 'yes', note: 'x', n: '3' }),
      {
        id: { type: 'string' },
        amt: { type: 'decimal', locale: 'de' },
        when: { type: 'date', pattern: 'dd/MM/yyyy' },
        ok: { type: 'boolean' },
        n: { type: 'integer' },
      },
    )
    expect(r).toEqual({
      ok: true,
      payload: { id: '007', amt: '1234.50', when: '2025-01-05', ok: true, note: 'x', n: 3 },
    })
  })
  it('null stays null for any type', () => {
    expect(applyFields(rec({ a: null }), { a: { type: 'integer' } })).toEqual({
      ok: true,
      payload: { a: null },
    })
  })
  it('a declared column missing from the record is a failure', () => {
    expect(applyFields(rec({ a: '1' }), { b: { type: 'integer' } })).toEqual({
      ok: false,
      failure: {
        file: 'f',
        row: 2,
        column: 'b',
        reason: 'declared field is not a column of the file',
      },
    })
  })
  it('integers beyond the safe range fail with a hint', () => {
    const r = applyFields(rec({ a: '9007199254740993' }), { a: { type: 'integer' } })
    expect(r).toEqual({
      ok: false,
      failure: {
        file: 'f',
        row: 2,
        column: 'a',
        reason: 'integer outside ±(2^53 − 1); declare it as string or decimal',
      },
    })
  })
  it('accepts native numbers and dates from a typed reader', () => {
    expect(
      applyFields(rec({ amt: 12.3, when: '2025-01-05', n: 4 }), {
        amt: { type: 'decimal', scale: 2 },
        when: { type: 'date', pattern: 'dd/MM/yyyy' },
        n: { type: 'integer' },
      }),
    ).toEqual({ ok: true, payload: { amt: '12.30', when: '2025-01-05', n: 4 } })
    expect(applyFields(rec({ n: 4.5 }), { n: { type: 'integer' } }).ok).toBe(false)
    expect(
      applyFields(rec({ when: '2025-01-05T12:00:00.000Z' }), { when: { type: 'datetime' } }),
    ).toEqual({ ok: true, payload: { when: '2025-01-05T12:00:00.000Z' } })
  })
  it('reports the first failing column with its reason', () => {
    expect(applyFields(rec({ a: 'x' }), { a: { type: 'decimal' } })).toEqual({
      ok: false,
      failure: { file: 'f', row: 2, column: 'a', reason: 'not a decimal (separator ".")' },
    })
    expect(applyFields(rec({ a: 'maybe' }), { a: { type: 'boolean' } }).ok).toBe(false)
    expect(applyFields(rec({ a: '2025/01/05' }), { a: { type: 'date' } })).toEqual({
      ok: false,
      failure: { file: 'f', row: 2, column: 'a', reason: 'not a date matching yyyy-MM-dd' },
    })
  })
})

describe('decimal with impliedDecimals', () => {
  it('reads digit text and whole numbers; anything else is a failure', () => {
    const spec = { type: 'decimal', impliedDecimals: 2 } as const
    expect(convert('000000012345', spec)).toEqual({ ok: true, value: '123.45' })
    expect(convert(12345, spec)).toEqual({ ok: true, value: '123.45' })
    expect(convert(null, spec)).toEqual({ ok: true, value: null })
    expect(convert('123.45', spec)).toEqual({
      ok: false,
      reason: 'not digits with 2 implied decimals',
    })
    expect(convert(1.5, spec)).toMatchObject({ ok: false })
  })
})
