import type { JsonObject } from '@portara-io/core'

import { validateSourceProfile } from '@portara-io/core'
import { describe, expect, it } from 'vitest'

import { buildProfile, collectSamples } from '../src/profile/profile.js'
import { shapeOf } from '../src/profile/shape.js'

const rows = (n: number): JsonObject[] =>
  Array.from({ length: n }, (_, i) => ({
    ref: `AT${String(1000 + i)}`,
    date: `2026-01-${String((i % 28) + 1).padStart(2, '0')}`,
    amount: `${i % 2 === 0 ? '-' : ''}${i}.50`,
    memo: i % 3 === 0 ? null : 'ZQX-SENTINEL ' + i,
    seq: i,
    card: { suffix: '12345', member: 'A NAME' },
    tags: ['a'],
  }))

const input = (r: JsonObject[]) => ({
  sourceId: 's',
  type: 'csv',
  pipeline: 'p',
  runId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
  generatedAt: '2026-10-07T00:00:00.000Z',
  sampleRows: 200,
  streams: [
    {
      descriptor: {
        name: 'tx',
        supportsIncremental: true,
        keyFields: ['ref'],
        cursorField: 'date',
      },
      rows: r,
      batchesRead: 1,
      cursor: { kind: 'file-watermark' as const, value: [] },
    },
  ],
})

describe('shapeOf', () => {
  it('masks letters, digits and whitespace, keeps punctuation, truncates at 32', () => {
    expect(shapeOf('AT1234')).toBe('AA9999')
    expect(shapeOf('Καφές 12,50')).toBe('AAAAA_99,99')
    expect(shapeOf(-12.5)).toBe('-99.9')
    expect(shapeOf('x'.repeat(40))).toBe('A'.repeat(32) + '…')
    expect(shapeOf(true)).toBeUndefined()
    expect(shapeOf({ a: 1 })).toBeUndefined()
  })
})

describe('buildProfile', () => {
  const profile = buildProfile(input(rows(30)))
  const stream = profile.streams[0]!
  const field = (p: string) => stream.fields.find((f) => f.path === p)!

  it('validates against the schema and carries no value', () => {
    expect(validateSourceProfile(profile).ok).toBe(true)
    expect(JSON.stringify(profile)).not.toContain('ZQX')
    expect(JSON.stringify(profile)).not.toContain('A NAME')
  })
  it('types, nulls, distinct, lengths and shapes', () => {
    expect(field('ref')).toMatchObject({
      types: { string: 30 },
      type: 'string',
      nulls: 0,
      distinct: 30,
      distinctCapped: false,
      length: { min: 6, max: 6 },
      shapes: [{ shape: 'AA9999', count: 30 }],
    })
    expect(field('memo').nulls).toBe(10)
    expect(field('amount').textLooksLike).toEqual({ kind: 'decimal', share: 1 })
    expect(field('date').textLooksLike).toEqual({ kind: 'date', share: 1 })
    expect(field('seq')).toMatchObject({ type: 'number', candidateCursor: true })
    expect(field('card.suffix')).toMatchObject({ types: { string: 30 } })
    expect(field('tags')).toMatchObject({ types: { array: 30 }, shapes: [] })
  })
  it('candidate keys and cursors, declared ones carried over', () => {
    expect(field('ref').candidateKey).toBe(true)
    expect(field('amount').candidateKey).toBe(false)
    expect(field('seq').candidateKey).toBe(true)
    expect(stream.candidateKeys).toEqual([['ref'], ['seq']])
    expect(field('date').candidateCursor).toBe(true)
    expect(stream.candidateCursors).toEqual(['date', 'seq'])
    expect(stream).toMatchObject({
      declaredKeyFields: ['ref'],
      declaredCursorField: 'date',
      cursorKind: 'file-watermark',
      rowsSampled: 30,
      batchesRead: 1,
    })
  })
  it('a pair is a candidate key when no single field is, from 20 rows', () => {
    const p = buildProfile(
      input(Array.from({ length: 20 }, (_, i) => ({ a: i % 4, b: Math.floor(i / 4) }))),
    )
    expect(p.streams[0]?.candidateKeys).toEqual([['a', 'b']])
  })
  it('no candidate key below 20 rows', () => {
    expect(buildProfile(input(rows(19))).streams[0]?.candidateKeys).toEqual([])
  })
  it('map-like nested keys are counted, not listed', () => {
    const p = buildProfile(
      input(Array.from({ length: 20 }, (_, i) => ({ accounts: { [`GB${i}`]: { balance: i } } }))),
    )
    const s = p.streams[0]!
    expect(s.fields.map((f) => f.path)).toEqual(['accounts'])
    expect(s.otherKeys).toBe(20)
    expect(JSON.stringify(p)).not.toContain('GB1')
  })
  it('nested keys seen in a single row are never listed, even in a tiny sample', () => {
    const p = buildProfile(
      input(
        Array.from({ length: 5 }, (_, i) => ({ accounts: { [`GB${i}SECRET`]: { balance: i } } })),
      ),
    )
    const s = p.streams[0]!
    expect(s.fields.map((f) => f.path)).toEqual(['accounts'])
    expect(s.otherKeys).toBe(5)
    expect(JSON.stringify(p)).not.toContain('SECRET')
  })
  it('map-like keys at the top level are counted, not listed', () => {
    const p = buildProfile(
      input(Array.from({ length: 20 }, (_, i) => ({ [`GB82WEST1234${i}`]: { balance: i } }))),
    )
    const s = p.streams[0]!
    expect(s.fields).toEqual([])
    expect(s.otherKeys).toBe(20)
    expect(JSON.stringify(p)).not.toContain('GB82')
  })
  it('a top-level key in 10 % of the rows is listed; one below is counted', () => {
    const r = Array.from({ length: 30 }, (_, i) => ({
      id: i,
      ...(i < 3 ? { often: 1 } : {}),
      ...(i < 2 ? { rare: 1 } : {}),
    }))
    const s = buildProfile(input(r)).streams[0]!
    expect(s.fields.map((f) => f.path)).toEqual(['id', 'often'])
    expect(s.otherKeys).toBe(1)
  })
  it('a decimal or decreasing numeric column is not a candidate cursor', () => {
    const p = buildProfile(
      input(Array.from({ length: 25 }, (_, i) => ({ bal: i + 0.5, down: 100 - i, up: i }))),
    )
    const f = (path: string) => p.streams[0]!.fields.find((x) => x.path === path)!
    expect(f('bal').candidateCursor).toBe(false)
    expect(f('down').candidateCursor).toBe(false)
    expect(f('up').candidateCursor).toBe(true)
  })
  it('caps distinct at 10 000', () => {
    const p = buildProfile(input(Array.from({ length: 10_050 }, (_, i) => ({ n: i }))))
    expect(p.streams[0]?.fields[0]).toMatchObject({ distinct: 10_000, distinctCapped: true })
  })
})

describe('collectSamples', () => {
  it('keeps up to n distinct values per field path', () => {
    const s = collectSamples(input(rows(30)), 3)
    expect(s.streams['tx']?.['ref']).toEqual(['AT1000', 'AT1001', 'AT1002'])
    expect(s.streams['tx']?.['card.suffix']).toEqual(['12345'])
    expect(s.profileVersion).toBe(1)
  })
})
