import { describe, expect, it } from 'vitest'

import { foldName, parseTaxonomy, resolvePath, TaxonomyError, taxonomyText } from '../src/index.js'

const SPEC = `
- Expenses:
    - Entertainment
    - Travel: [Flights, Hotels, Local transport]
    - Software services
- Cash inflows:
    - Client payments
    - Funding or money transfer
`
describe('parseTaxonomy', () => {
  it('reads the three-level shape of the spec', () => {
    const t = parseTaxonomy(SPEC)
    expect(t.groups.map((g) => g.name)).toEqual(['Expenses', 'Cash inflows'])
    expect(t.groups[0]?.categories[1]).toEqual({
      name: 'Travel',
      details: ['Flights', 'Hotels', 'Local transport'],
    })
    expect(t.groups[0]?.categories[0]).toEqual({ name: 'Entertainment', details: [] })
  })
  it('rejects a document that is not a list, an empty list, and a fourth level', () => {
    expect(() => parseTaxonomy('Expenses: [a]')).toThrow(TaxonomyError)
    expect(() => parseTaxonomy('[]')).toThrow(/at least one group/)
    expect(() => parseTaxonomy('- G:\n    - C:\n        - D:\n            - E\n')).toThrow(
      /three levels/,
    )
  })
  it('rejects a name used twice, at the same or at different levels, after folding', () => {
    expect(() => parseTaxonomy('- Travel:\n    - Hotels\n- travel :\n    - Flights\n')).toThrow(
      /"travel"/,
    )
    expect(() => parseTaxonomy('- Travel:\n    - Travel\n')).toThrow(/"travel"/)
  })
  it('renders a canonical text and folds names', () => {
    expect(taxonomyText(parseTaxonomy(SPEC)).split('\n')[3]).toBe('Expenses > Travel > Flights')
    expect(foldName('  Local   Transport ')).toBe('local transport')
  })
  it('resolves an answer by folded name and reports a wrong path', () => {
    const t = parseTaxonomy(SPEC)
    expect(resolvePath(t, 'expenses', 'TRAVEL', 'hotels')).toEqual({
      ok: true,
      categoryGroup: 'Expenses',
      category: 'Travel',
      categoryDetail: 'Hotels',
    })
    expect(resolvePath(t, 'Expenses', 'Client payments', null)).toEqual({
      ok: false,
      error: 'category "Client payments" is not under group "Expenses"',
    })
    expect(resolvePath(t, 'Expenses', 'Entertainment', 'Hotels')).toEqual({
      ok: false,
      error: 'detail "Hotels" is not under category "Entertainment"',
    })
    expect(resolvePath(t, 'Income', 'x', null)).toEqual({
      ok: false,
      error: 'group "Income" is not in the taxonomy',
    })
  })
})
