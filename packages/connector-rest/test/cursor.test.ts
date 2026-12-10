import { describe, expect, it } from 'vitest'

import { maxCursor, windowFor } from '../src/cursor.js'

const now = new Date('2026-09-24T10:00:00Z')

describe('windowFor', () => {
  it('uses start when there is no cursor, formatted per spec', () => {
    expect(
      windowFor(undefined, { start: '2026-01-15', format: 'date', zone: 'utc', overlapMs: 0 }, now),
    ).toEqual({ from: '2026-01-15', to: '2026-09-24', today: '2026-09-24' })
    expect(windowFor(undefined, { format: 'date', zone: 'utc', overlapMs: 0 }, now)).toEqual({
      to: '2026-09-24',
      today: '2026-09-24',
    })
  })

  it('subtracts the overlap from a timestamp cursor', () => {
    const w = windowFor(
      { kind: 'timestamp', value: '2026-09-20' },
      { format: 'date', zone: 'utc', overlapMs: 14 * 86_400_000 },
      now,
    )
    expect(w.from).toBe('2026-09-06')
    const dt = windowFor(
      { kind: 'timestamp', value: '2026-09-20T12:00:00Z' },
      { format: 'date-time', zone: 'utc', overlapMs: 3_600_000 },
      now,
    )
    expect(dt.from).toBe('2026-09-20T11:00:00.000Z')
  })

  it('renders `to` as the end of today, stable within the day', () => {
    expect(windowFor(undefined, { format: 'date-time', zone: 'utc', overlapMs: 0 }, now).to).toBe(
      '2026-09-24T23:59:59.000Z',
    )
    expect(
      windowFor(
        undefined,
        { format: 'date-time', zone: 'utc', overlapMs: 0 },
        new Date('2026-09-24T22:30:00Z'),
      ).to,
    ).toBe('2026-09-24T23:59:59.000Z')
    expect(windowFor(undefined, { format: 'date', zone: 'utc', overlapMs: 0 }, now).to).toBe(
      '2026-09-24',
    )
  })

  it('zone "none" renders date-times without a zone suffix', () => {
    const w = windowFor(
      { kind: 'timestamp', value: '2026-09-20T12:00:00Z' },
      { start: '2026-01-15', format: 'date-time', zone: 'none', overlapMs: 3_600_000 },
      now,
    )
    expect(w).toEqual({
      from: '2026-09-20T11:00:00',
      to: '2026-09-24T23:59:59',
      today: '2026-09-24',
    })
  })

  it('defaults to a date window with no start when the stream declares none', () => {
    expect(windowFor({ kind: 'timestamp', value: '2026-09-20' }, undefined, now)).toEqual({
      from: '2026-09-20',
      to: '2026-09-24',
      today: '2026-09-24',
    })
  })

  it('treats an unparseable cursor as no cursor (re-reads from start)', () => {
    expect(
      windowFor(
        { kind: 'timestamp', value: 'not-a-date' },
        { start: '2026-01-15', format: 'date', zone: 'utc', overlapMs: 0 },
        now,
      ).from,
    ).toBe('2026-01-15')
  })
})

describe('maxCursor', () => {
  it('compares ISO strings and numbers', () => {
    expect(maxCursor('2026-01-01', '2026-01-02')).toBe('2026-01-02')
    expect(maxCursor('2026-01-03', '2026-01-02')).toBe('2026-01-03')
    expect(maxCursor(undefined, 3)).toBe(3)
    expect(maxCursor(5, 3)).toBe(5)
    expect(maxCursor(3, undefined)).toBe(3)
  })

  it('ignores null and undefined values', () => {
    expect(maxCursor(undefined, undefined)).toBe(undefined)
    expect(maxCursor('2026-01-01', null)).toBe('2026-01-01')
    expect(maxCursor(null, '2026-01-01')).toBe('2026-01-01')
  })
})
