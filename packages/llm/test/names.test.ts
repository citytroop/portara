import { describe, expect, it } from 'vitest'

import { NameBook } from '../src/index.js'

describe('NameBook', () => {
  it('adopts the first spelling and folds later variants onto it', () => {
    const b = new NameBook()
    expect(b.adopt('Expenses', 'Travel', 'Hotels')).toEqual({
      categoryGroup: 'Expenses',
      category: 'Travel',
      categoryDetail: 'Hotels',
    })
    expect(b.adopt('expenses ', 'TRAVEL', null)).toEqual({
      categoryGroup: 'Expenses',
      category: 'Travel',
      categoryDetail: null,
    })
    expect(b.snapshot()).toEqual([
      { name: 'Expenses', categories: [{ name: 'Travel', details: ['Hotels'] }] },
    ])
  })
  it('keeps same-named categories under different groups apart and adds new details', () => {
    const b = new NameBook()
    b.adopt('A', 'Other', 'x')
    b.adopt('B', 'Other', 'y')
    b.adopt('a', 'other', 'X ')
    b.adopt('A', 'Other', 'z')
    expect(b.snapshot()).toEqual([
      { name: 'A', categories: [{ name: 'Other', details: ['x', 'z'] }] },
      { name: 'B', categories: [{ name: 'Other', details: ['y'] }] },
    ])
  })
})
