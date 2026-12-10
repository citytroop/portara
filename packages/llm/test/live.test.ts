import { describe, expect, it } from 'vitest'

import {
  answerSchema,
  checkAnswerShape,
  createAnthropicProvider,
  parseTaxonomy,
  renderSystem,
  renderUser,
  resolvePath,
} from '../src/index.js'

const SPEC = `
- Expenses:
    - Entertainment
    - Travel: [Flights, Hotels, Local transport]
    - Software services
- Cash inflows:
    - Client payments
    - Funding or money transfer
`

// Gated: runs only with PORTARA_LIVE_LLM=1 and an ANTHROPIC_API_KEY; skipped (no network) otherwise.
const live = process.env['PORTARA_LIVE_LLM'] === '1' && Boolean(process.env['ANTHROPIC_API_KEY'])

describe.skipIf(!live)('Anthropic provider, live (Haiku 5.5, a few cents)', () => {
  it('answers with one entry per index in the closed taxonomy', async () => {
    const taxonomy = parseTaxonomy(SPEC)
    const items = [
      { description: 'UBER *TRIP', amount: '-12.40', currency: 'GBP' },
      { description: 'STRIPE PAYOUT', amount: '2400.00', currency: 'GBP' },
    ]
    const p = createAnthropicProvider({ model: 'claude-haiku-5-5' })
    const res = await p.classify({
      model: 'claude-haiku-5-5',
      system: renderSystem({
        instructions: 'A small software consultancy.',
        taxonomy,
        promptVersion: 1,
      }),
      user: renderUser(items),
      schema: answerSchema(taxonomy),
      items,
    })
    expect(res.answers.map((a) => a.index).sort()).toEqual([0, 1])
    for (const a of res.answers) {
      expect(checkAnswerShape(a)).toBeUndefined()
      expect(resolvePath(taxonomy, a.categoryGroup, a.category, a.categoryDetail).ok).toBe(true)
      expect(a.confidence).toBeGreaterThanOrEqual(0)
      expect(a.confidence).toBeLessThanOrEqual(1)
    }
    expect(res.usage.inputTokens).toBeGreaterThan(0)
  }, 120_000)
})
