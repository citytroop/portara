import { describe, expect, it } from 'vitest'

import { buildDeriveStep } from '../src/steps/derive.js'
import { buildFilterStep } from '../src/steps/filter.js'
import { ctx, row } from './helpers.js'

describe('filter', () => {
  it('keeps truthy, drops falsy, never fails a clean drop', async () => {
    const step = buildFilterStep('1:filter', "status == 'booked'")
    const out = await step.apply(
      [row({ status: 'booked' }, 'a'), row({ status: 'pending' }, 'b')],
      ctx,
    )
    expect(out.ok.map((r) => r.meta.idempotencyKey)).toEqual(['a'])
    expect(out.failed).toEqual([])
  })
  it('a missing field drops (undefined is falsy), it does not fail', async () => {
    const step = buildFilterStep('1:filter', 'flagged')
    const out = await step.apply([row({ x: 1 })], ctx)
    expect(out.ok).toEqual([])
    expect(out.failed).toEqual([])
  })
  it('an expression that throws causes a row failure (terminal)', async () => {
    const step = buildFilterStep('1:filter', "m|matches('a','g')")
    const out = await step.apply([row({ m: 'abc' })], ctx)
    expect(out.ok).toEqual([])
    expect(out.failed).length(1)
    expect(out.failed[0]).toMatchObject({
      stepId: '1:filter',
      errorClass: 'terminal',
    })
  })
})

describe('derive', () => {
  it('adds fields from the snapshot; siblings cannot see each other', async () => {
    const step = buildDeriveStep('2:derive', { double: 'n * 2', quad: 'double * 2' })
    const out = await step.apply([row({ n: 2 })], ctx)
    expect(out.ok[0]?.payload['double']).toBe(4)
    expect(out.ok[0]?.payload['quad']).toBeNull() // double not visible within the step
  })
  it('can overwrite an existing field', async () => {
    const step = buildDeriveStep('2:derive', { n: 'n * 10' })
    const out = await step.apply([row({ n: 5 })], ctx)
    expect(out.ok[0]?.payload['n']).toBe(50)
  })
  it('an expression that throws causes a row failure (terminal)', async () => {
    const step = buildDeriveStep('2:derive', { result: "m|matches('a','g')" })
    const out = await step.apply([row({ m: 'abc' })], ctx)
    expect(out.ok).toEqual([])
    expect(out.failed).length(1)
    expect(out.failed[0]).toMatchObject({
      stepId: '2:derive',
      errorClass: 'terminal',
    })
    // Message should name the field
    expect(out.failed[0]?.message).toContain('result')
  })
})
