import { describe, expect, it } from 'vitest'

import { buildMapStep } from '../src/steps/map.js'
import { ctx, row } from './helpers.js'

describe('map', () => {
  it('renames, casts, defaults and derives in one step', async () => {
    const step = buildMapStep('0:map', {
      amount: { from: 'Amount', cast: 'decimal', locale: 'el', scale: 2 },
      bookedAt: { from: 'Date', cast: 'date', pattern: 'dd/MM/yyyy' },
      note: { default: '' },
      // Expressions see the INPUT snapshot: `amount` does not exist yet there,
      // so this is undefined → null. `Amount` (the raw field) does exist.
      vat: { expression: 'number(amount) * 0' },
      gross: { expression: 'Amount != null ? 1 : 0' },
    })
    const out = await step.apply([row({ Amount: '1.234,50', Date: '31/01/2026' })], ctx)
    expect(out.failed).toEqual([])
    expect(out.ok[0]?.payload).toEqual({
      amount: '1234.50',
      bookedAt: '2026-01-31',
      note: '',
      vat: null,
      gross: 1,
    })
    expect(out.ok[0]?.meta.idempotencyKey).toBe('k') // meta untouched
  })
  it('default fills null/absent only — never 0, false or empty-string-present', async () => {
    const step = buildMapStep('0:map', {
      a: { default: 9 },
      b: { default: 9 },
      c: { default: 9 },
      d: { default: 9 },
    })
    const out = await step.apply([row({ a: 0, b: false, c: '', d: null })], ctx)
    expect(out.ok[0]?.payload).toEqual({ a: 0, b: false, c: '', d: 9 })
  })
  it('a failed cast poisons the row, not the batch, with a value-free message', async () => {
    const step = buildMapStep('0:map', { amount: { cast: 'decimal' } })
    const out = await step.apply(
      [row({ amount: 'twelve' }, 'bad'), row({ amount: '12.5' }, 'good')],
      ctx,
    )
    expect(out.ok.map((r) => r.meta.idempotencyKey)).toEqual(['good'])
    expect(out.failed[0]).toMatchObject({ stepId: '0:map', errorClass: 'terminal' })
    expect(out.failed[0]?.message).not.toContain('twelve')
  })
  it('expression on a missing field gives null, then default applies', async () => {
    const step = buildMapStep('0:map', { total: { expression: 'amount + fee', default: null } })
    const out = await step.apply([row({ amount: 1 })], ctx)
    expect(out.ok[0]?.payload['total']).toBeNull()
  })
  it('rename removes the source; targets compute from the input snapshot', async () => {
    const step = buildMapStep('0:map', { b: { from: 'a' }, c: { expression: 'a' } })
    const out = await step.apply([row({ a: 1 })], ctx)
    expect(out.ok[0]?.payload).toEqual({ b: 1, c: 1 }) // both read the snapshot's a; a removed once
  })
  it('casting integers out of safe range fails', async () => {
    const step = buildMapStep('0:map', { n: { cast: 'integer' } })
    const out = await step.apply([row({ n: '9007199254740993' })], ctx)
    expect(out.failed).toHaveLength(1)
  })
  it('casts scalars: string, integer, number, boolean, implied decimals, datetime', async () => {
    const step = buildMapStep('0:map', {
      s: { cast: 'string' },
      i: { cast: 'integer' },
      n: { cast: 'number' },
      b: { cast: 'boolean' },
      t: { cast: 'boolean' },
      d: { cast: 'decimal', impliedDecimals: 2, scale: 2 },
      dn: { cast: 'decimal', scale: 2 },
      dt: { cast: 'datetime', pattern: 'dd/MM/yyyy HH:mm', timezone: 'UTC' },
      iso: { cast: 'date' },
    })
    const out = await step.apply(
      [
        row({
          s: 12,
          i: '+42',
          n: '1.5',
          b: ' Yes ',
          t: false,
          d: '000123',
          dn: 3,
          dt: '31/01/2026 10:30',
          iso: '2026-01-31',
        }),
      ],
      ctx,
    )
    expect(out.failed).toEqual([])
    expect(out.ok[0]?.payload).toEqual({
      s: '12',
      i: 42,
      n: 1.5,
      b: true,
      t: false,
      d: '1.23',
      dn: '3.00',
      dt: '2026-01-31T10:30:00.000Z',
      iso: '2026-01-31',
    })
  })
  it('fails (value-free) on non-ISO date without pattern, objects as string, and throwing expressions', async () => {
    const step = buildMapStep('0:map', { d: { cast: 'date' } })
    const out = await step.apply([row({ d: '31/01/2026' })], ctx)
    expect(out.failed[0]?.message).not.toContain('31/01')
    const s = await buildMapStep('0:map', { x: { cast: 'string' } }).apply(
      [row({ x: { a: 1 } })],
      ctx,
    )
    expect(s.failed).toHaveLength(1)
  })
  it('throws at build time on an uncompilable expression', () => {
    expect(() => buildMapStep('0:map', { x: { expression: '1 +' } })).toThrow()
  })
  it('an expression that throws fails the row, naming the field and no values', async () => {
    const step = buildMapStep('0:map', { x: { expression: "m|matches('a','g')" } })
    const out = await step.apply([row({ m: 'secret-cell' })], ctx)
    expect(out.failed).toHaveLength(1)
    expect(out.failed[0]).toMatchObject({ stepId: '0:map', errorClass: 'terminal' })
    expect(out.failed[0]?.message).toContain('x')
    expect(out.failed[0]?.message).not.toContain('secret-cell')
  })
  it('a swap keeps both fields, each reading the input snapshot', async () => {
    const step = buildMapStep('0:map', { a: { from: 'b' }, b: { from: 'a' } })
    const out = await step.apply([row({ a: 1, b: 2 })], ctx)
    expect(out.ok[0]?.payload).toEqual({ a: 2, b: 1 })
  })
  it('a failed cast fails the row even when a default exists', async () => {
    const step = buildMapStep('0:map', { amount: { cast: 'decimal', default: '0.00' } })
    const out = await step.apply([row({ amount: 'twelve' })], ctx)
    expect(out.ok).toEqual([])
    expect(out.failed).toHaveLength(1)
  })
  it('a datetime cast failure is terminal', async () => {
    const step = buildMapStep('0:map', { t: { cast: 'datetime', pattern: 'dd/MM/yyyy HH:mm' } })
    const out = await step.apply([row({ t: 'nonsense' })], ctx)
    expect(out.failed[0]).toMatchObject({ errorClass: 'terminal', stepId: '0:map' })
    expect(out.failed[0]?.message).toContain('t')
    expect(out.failed[0]?.message).not.toContain('nonsense')
  })
  it.each([
    ['integer', 'not-an-int-9'],
    ['boolean', 'maybe-zz'],
    ['string', { leak: 'obj-val' }],
  ] as const)('%s cast failure message names the field, never the value', async (cast, bad) => {
    const step = buildMapStep('0:map', { fieldQ: { cast } })
    const out = await step.apply([row({ fieldQ: bad })], ctx)
    const msg = out.failed[0]?.message ?? ''
    expect(msg).toContain('fieldQ')
    expect(msg).not.toContain(typeof bad === 'string' ? bad : 'obj-val')
  })
})
