import { describe, expect, it } from 'vitest'

import { NameBook, parseTaxonomy, renderSystem, renderUser, resolveFlags } from '../src/index.js'

const SPEC = `
- Expenses:
    - Entertainment
    - Travel: [Flights, Hotels, Local transport]
    - Software services
- Cash inflows:
    - Client payments
    - Funding or money transfer
`

describe('renderSystem', () => {
  it('is byte-stable, contains the instructions verbatim and the taxonomy text in closed mode', () => {
    const p = {
      instructions: '# Rules\nPersonal spend is flagged personal.',
      taxonomy: parseTaxonomy(SPEC),
      promptVersion: 1,
    }
    expect(renderSystem(p)).toBe(renderSystem(p))
    expect(renderSystem(p)).toContain('# Rules\nPersonal spend is flagged personal.')
    expect(renderSystem(p)).toContain('Expenses > Travel > Flights')
    expect(renderSystem(p)).toContain('## Taxonomy')
    expect(renderSystem(p)).not.toContain('## Naming')
    expect(renderSystem(p)).toContain('Prompt version: 1')
  })
  it('lists only needs-review in the answer section when no flags are given', () => {
    const sys = renderSystem({ instructions: 'x', taxonomy: undefined, promptVersion: 3 })
    expect(sys).toContain('- needs-review: a person should look at this row')
    expect(sys.match(/^- [a-z0-9-]+: /gm)).toHaveLength(4) // confidence, note, flags, needs-review
    expect(sys).toContain('## Answer')
    expect(sys.endsWith('Prompt version: 3')).toBe(true)
  })
  it('lists the declared flags with their meanings, in order, before needs-review', () => {
    const flags = resolveFlags({ urgent: 'needs an answer today', spam: 'unwanted bulk mail' })
    const sys = renderSystem({ instructions: 'x', taxonomy: undefined, promptVersion: 1, flags })
    const urgent = sys.indexOf('- urgent: needs an answer today')
    const spam = sys.indexOf('- spam: unwanted bulk mail')
    const review = sys.indexOf('- needs-review:')
    expect(urgent).toBeGreaterThan(-1)
    expect(spam).toBeGreaterThan(urgent)
    expect(review).toBeGreaterThan(spam)
  })
  it('carries no domain wording of its own', () => {
    const sys = renderSystem({ instructions: 'x', taxonomy: undefined, promptVersion: 1 })
    expect(sys).not.toMatch(/bank|transaction|bookkeep|ledger|business|money/i)
    expect(sys.startsWith('You are a data classifier. For each row you are given')).toBe(true)
  })
  it('open mode says to propose names and has no taxonomy section', () => {
    const sys = renderSystem({ instructions: 'x', taxonomy: undefined, promptVersion: 1 })
    expect(sys).toMatch(/propose/i)
    expect(sys).toContain('## Naming')
    expect(sys).not.toContain('## Taxonomy')
  })
})

describe('renderUser', () => {
  it('lists the known names first, then one JSON line per item in order', () => {
    const book = new NameBook()
    book.adopt('Expenses', 'Travel', null)
    const user = renderUser(
      [{ description: 'UBER' }, { description: 'KLM', amount: 5 }],
      book.snapshot(),
    )
    expect(user.indexOf('Expenses')).toBeLessThan(user.indexOf('"index":0'))
    expect(user).toContain('\n\nRows:\n')
    expect(user).not.toMatch(/transaction/i)
    expect(user).toContain('{"index":0,"description":"UBER"}')
    expect(user).toContain('{"index":1,"description":"KLM","amount":5}')
    expect(user.indexOf('"index":0')).toBeLessThan(user.indexOf('"index":1'))
  })
  it('has no known-names block when none are given', () => {
    const user = renderUser([{ d: 'x' }])
    expect(user).toBe('{"index":0,"d":"x"}')
  })
})
