import type { JsonObject } from '@portara-io/core'

import { describe, expect, it } from 'vitest'

import { buildDeriveStep } from '../src/steps/derive.js'
import { buildLookupStep } from '../src/steps/lookup.js'
import { buildMapStep } from '../src/steps/map.js'
import { ctx, row } from './helpers.js'

const protoPayload = (): Record<string, unknown> =>
  JSON.parse('{"__proto__": {"x": 1}, "a": 1}') as Record<string, unknown>

function expectPreserved(payload: JsonObject | undefined): void {
  expect(payload).toBeDefined()
  expect(Object.getPrototypeOf(payload)).toBe(Object.prototype)
  expect(Object.hasOwn(payload as object, '__proto__')).toBe(true)
  expect(Object.getOwnPropertyDescriptor(payload, '__proto__')?.value).toEqual({ x: 1 })
  expect(JSON.stringify(payload)).toContain('"__proto__":{"x":1}')
}

describe('prototype-safe payload rebuild', () => {
  it('map preserves an own __proto__ field and leaves the prototype alone', async () => {
    const step = buildMapStep('0:map', { b: { from: 'a' } })
    const out = await step.apply([row(protoPayload())], ctx)
    expect(out.failed).toEqual([])
    const payload = out.ok[0]?.payload
    expectPreserved(payload)
    expect(payload?.['b']).toBe(1)
    expect((payload as { x?: unknown } | undefined)?.x).toBeUndefined()
  })
  it('derive preserves an own __proto__ field', async () => {
    const step = buildDeriveStep('0:derive', { b: 'a + 1' })
    const out = await step.apply([row(protoPayload())], ctx)
    expect(out.failed).toEqual([])
    expectPreserved(out.ok[0]?.payload)
    expect(out.ok[0]?.payload['b']).toBe(2)
  })
  it('an expression returning an object with an own __proto__ key keeps it', async () => {
    const step = buildDeriveStep('0:derive', { copy: 'payload' })
    const out = await step.apply([row(protoPayload())], ctx)
    const copy = out.ok[0]?.payload['copy'] as JsonObject
    expect(Object.hasOwn(copy, '__proto__')).toBe(true)
    expect(JSON.stringify(copy)).toContain('"__proto__":{"x":1}')
  })
  it('map from: constructor on an absent field is absent, not the inherited function', async () => {
    const step = buildMapStep('0:map', { c: { from: 'constructor' } })
    const out = await step.apply([row({ a: 1 })], ctx)
    expect(out.failed).toEqual([])
    expect(out.ok[0]?.payload['c']).toBeNull()
  })
  it('lookup on an absent inherited name is a miss, never a hit', async () => {
    // Plain member access would answer Object.prototype for '__proto__', whose
    // String() is "[object Object]" — a table key away from a bogus hit on a field
    // the record does not have.
    const step = await buildLookupStep(
      '0:lookup',
      { field: '__proto__', into: 'got', table: { '[object Object]': 'WRONG' }, onMiss: 'null' },
      { baseDir: '.' },
    )
    const out = await step.apply([row({ a: 1 })], ctx)
    expect(out.failed).toEqual([])
    expect(out.ok[0]?.payload['got']).toBeNull()
  })
  it('lookup writes its target as an own key', async () => {
    const step = await buildLookupStep(
      '0:lookup',
      { field: 'a', into: '__proto__', table: { '1': 'hit' } },
      { baseDir: '.' },
    )
    const out = await step.apply([row({ a: 1 })], ctx)
    const payload = out.ok[0]?.payload
    expect(Object.getPrototypeOf(payload)).toBe(Object.prototype)
    expect(Object.getOwnPropertyDescriptor(payload, '__proto__')?.value).toBe('hit')
  })
  it('map target __proto__ lands as an own key', async () => {
    const step = buildMapStep('0:map', { ['__proto__']: { from: 'a' } })
    const out = await step.apply([row({ a: 1 })], ctx)
    const payload = out.ok[0]?.payload
    expect(Object.getPrototypeOf(payload)).toBe(Object.prototype)
    expect(Object.getOwnPropertyDescriptor(payload, '__proto__')?.value).toBe(1)
    expect(JSON.stringify(payload)).toContain('"__proto__":1')
  })
  it('derive target __proto__ lands as an own key', async () => {
    const step = buildDeriveStep('0:derive', { ['__proto__']: 'a + 1' })
    const out = await step.apply([row({ a: 1 })], ctx)
    const payload = out.ok[0]?.payload
    expect(Object.getPrototypeOf(payload)).toBe(Object.prototype)
    expect(Object.getOwnPropertyDescriptor(payload, '__proto__')?.value).toBe(2)
    expect(JSON.stringify(payload)).toContain('"__proto__":2')
  })
})
