import { describe, expect, it } from 'vitest'

import { compilePattern, excelSerialToIso, parseDate, parseDateTime } from '../src/fields/date.js'

describe('dates', () => {
  it('parses dd/MM/yyyy and rejects impossible dates', () => {
    const p = compilePattern('dd/MM/yyyy')
    expect(parseDate('05/01/2025', p)).toBe('2025-01-05')
    expect(parseDate('31/02/2025', p)).toBeUndefined()
    expect(parseDate('5/1/2025', p)).toBeUndefined()
    expect(parseDate('2025-01-05', p)).toBeUndefined()
  })
  it('single-letter tokens accept one or two digits; yy pivots at 70', () => {
    const p = compilePattern('d/M/yy')
    expect(parseDate('5/1/25', p)).toBe('2025-01-05')
    expect(parseDate('05/12/69', p)).toBe('2069-12-05')
    expect(parseDate('05/12/70', p)).toBe('1970-12-05')
  })
  it('MMM takes English month abbreviations, case-insensitive', () => {
    expect(parseDate('Dec 06, 2024', compilePattern('MMM dd, yyyy'))).toBe('2024-12-06')
    expect(parseDate('06-dec-2024', compilePattern('dd-MMM-yyyy'))).toBe('2024-12-06')
  })
  it('the default date pattern is ISO', () => {
    expect(parseDate('2025-01-05', compilePattern('yyyy-MM-dd'))).toBe('2025-01-05')
  })
  it('datetimes take a timezone when the text has no offset', () => {
    const p = compilePattern('yyyy-MM-dd HH:mm:ss')
    expect(parseDateTime('2025-01-05 10:00:00', p, 'UTC')).toBe('2025-01-05T10:00:00.000Z')
    expect(parseDateTime('2025-07-05 10:00:00', p, 'Europe/Athens')).toBe(
      '2025-07-05T07:00:00.000Z',
    )
    expect(parseDateTime('2025-01-05 10:00:00', p, 'Not/AZone')).toBeUndefined()
  })
  it('literal text in the pattern must match exactly', () => {
    expect(parseDate('2025.01.05', compilePattern('yyyy-MM-dd'))).toBeUndefined()
  })
  it('converts Excel serials in both date systems', () => {
    expect(excelSerialToIso(45658, false)).toBe('2025-01-01')
    expect(excelSerialToIso(45658.5, false)).toBe('2025-01-01T12:00:00.000Z')
    expect(excelSerialToIso(44196, true)).toBe('2025-01-01')
    // The 1900 system's phantom leap day: serials after 60 are offset by one.
    expect(excelSerialToIso(61, false)).toBe('1900-03-01')
  })
})
