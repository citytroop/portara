import { describe, expect, it } from 'vitest'

import {
  compilePattern,
  DECIMAL_LOCALES,
  decimalFromNumber,
  excelSerialToIso,
  negateDecimal,
  parseDate,
  parseDateTime,
  parseDecimalText,
  parseImpliedDecimal,
} from '../src/index.js'

describe('core parse', () => {
  it('parses locale decimals', () => {
    expect(parseDecimalText('1.234,56', DECIMAL_LOCALES['el']!)).toBe('1234.56')
    expect(parseDecimalText('1 234,56', DECIMAL_LOCALES['fr']!)).toBe('1234.56')
    expect(parseDecimalText('not a number', { decimalSeparator: '.' })).toBeUndefined()
    expect(decimalFromNumber(-12.3, 2)).toBe('-12.30')
    expect(negateDecimal('0.00')).toBe('0.00')
    expect(parseImpliedDecimal('000012345', 2)).toBe('123.45')
  })
  it('parses pattern dates', () => {
    const p = compilePattern('dd/MM/yyyy')
    expect(parseDate('31/01/2026', p)).toBe('2026-01-31')
    expect(parseDate('31/02/2026', p)).toBeUndefined()
    expect(parseDateTime('31/01/2026 10:00', compilePattern('dd/MM/yyyy HH:mm'), 'UTC')).toBe(
      '2026-01-31T10:00:00.000Z',
    )
    expect(excelSerialToIso(45000, false)).toBe('2023-03-15')
  })
})
