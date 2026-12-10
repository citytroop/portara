import { describe, expect, it } from 'vitest'

import {
  decimalFromNumber,
  negateDecimal,
  parseDecimalText,
  parseImpliedDecimal,
} from '../src/fields/decimal.js'

const en = { decimalSeparator: '.' }
const de = { decimalSeparator: ',', groupSeparator: '.' }

describe('parseDecimalText', () => {
  it('keeps the scale as written and normalises the separator', () => {
    expect(parseDecimalText('12.50', en)).toBe('12.50')
    expect(parseDecimalText('-0.5', en)).toBe('-0.5')
    expect(parseDecimalText('+7', en)).toBe('7')
    expect(parseDecimalText('1.234,50', de)).toBe('1234.50')
    expect(parseDecimalText(' 12 ', en)).toBe('12')
  })
  it('applies scale by rounding half away from zero', () => {
    expect(parseDecimalText('12.345', { ...en, scale: 2 })).toBe('12.35')
    expect(parseDecimalText('-12.345', { ...en, scale: 2 })).toBe('-12.35')
    expect(parseDecimalText('12', { ...en, scale: 2 })).toBe('12.00')
  })
  it('decimal: a group of fewer than three digits is an error', () => {
    expect(parseDecimalText('1.5', de)).toBeUndefined()
    expect(parseDecimalText('1.234.5', de)).toBeUndefined()
  })
  it('rejects text that is not a decimal', () => {
    for (const bad of ['', 'abc', '1e5', '1,5', '--1', '.', '1.2.3']) {
      expect(parseDecimalText(bad, en), bad).toBeUndefined()
    }
  })
  it('fr accepts a normal or narrow no-break space as the group separator', () => {
    expect(parseDecimalText('1 234,5', { decimalSeparator: ',', groupSeparator: ' ' })).toBe(
      '1234.5',
    )
    expect(parseDecimalText('1 234,5', { decimalSeparator: ',', groupSeparator: ' ' })).toBe(
      '1234.5',
    )
  })
})

describe('decimalFromNumber', () => {
  it('uses the shortest round-trip form, never exponent notation', () => {
    expect(decimalFromNumber(12.34)).toBe('12.34')
    expect(decimalFromNumber(-0)).toBe('0')
    expect(decimalFromNumber(1e21)).toBe('1000000000000000000000')
    expect(decimalFromNumber(1e-7)).toBe('0.0000001')
  })
  it('applies scale', () => {
    expect(decimalFromNumber(12.3, 2)).toBe('12.30')
    expect(decimalFromNumber(12.345, 2)).toBe('12.35')
    expect(decimalFromNumber(-0.001, 2)).toBe('0.00')
  })
  it('throws on non-finite', () => {
    expect(() => decimalFromNumber(Number.NaN)).toThrow()
  })
})

describe('negateDecimal', () => {
  it('flips the sign and leaves zero alone', () => {
    expect(negateDecimal('12.30')).toBe('-12.30')
    expect(negateDecimal('-12.30')).toBe('12.30')
    expect(negateDecimal('0.00')).toBe('0.00')
  })
})

describe('parseImpliedDecimal', () => {
  it('puts the decimal point where the layout implies it', () => {
    expect(parseImpliedDecimal('000000012345', 2)).toBe('123.45')
    expect(parseImpliedDecimal('-5', 2)).toBe('-0.05')
    expect(parseImpliedDecimal('0000', 2)).toBe('0.00')
    expect(parseImpliedDecimal('12345', 0)).toBe('12345')
    expect(parseImpliedDecimal('+00100', 3, 2)).toBe('0.10')
  })
  it('accepts digits and an optional leading sign only', () => {
    expect(parseImpliedDecimal('12.5', 2)).toBeUndefined()
    expect(parseImpliedDecimal('123-', 2)).toBeUndefined()
    expect(parseImpliedDecimal('', 2)).toBeUndefined()
  })
})
