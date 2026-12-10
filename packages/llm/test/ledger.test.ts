import { describe, expect, it } from 'vitest'

import { CostLedger } from '../src/ledger.js'

describe('CostLedger', () => {
  it('sums usage and prices Opus 5.5; an unknown model has a null estimate', () => {
    const l = new CostLedger('claude-opus-5-5')
    l.addCall(
      {
        inputTokens: 1_000_000,
        outputTokens: 500_000,
        cacheReadTokens: 1_000_000,
        cacheWriteTokens: 0,
      },
      50,
    )
    l.addCacheHits(7)
    l.addFailedCall()
    l.addUnclassified(3)
    expect(l.report()).toEqual({
      calls: 1,
      failedCalls: 1,
      sent: 50,
      cacheHits: 7,
      unclassified: 3,
      inputTokens: 1_000_000,
      outputTokens: 500_000,
      cacheReadTokens: 1_000_000,
      cacheWriteTokens: 0,
      estimatedUsd: 14.4,
    })
    expect(new CostLedger('my-model').report().estimatedUsd).toBeNull()
  })
})
