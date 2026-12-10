import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { LimiterLike } from '../src/http/client.js'

import { RateLimiter } from '../src/ratelimit/limiter.js'

let t = Date.parse('2026-09-24T10:00:00Z')
const now = () => new Date(t)
const slept: number[] = []
const sleep = async (ms: number) => {
  slept.push(ms)
  t += ms
}
const ledger = () => join(mkdtempSync(join(tmpdir(), 'portara-rl-')), 'budget.json')

// Structural proof that RateLimiter satisfies what HttpClient expects.
const _l: LimiterLike = new RateLimiter({ ledgerPath: ledger(), now, sleep })
void _l

describe('RateLimiter', () => {
  it('allows maxCallsPerDay per bucket then throws BudgetExhaustedError with the reset time', async () => {
    const rl = new RateLimiter({ ledgerPath: ledger(), maxCallsPerDay: 2, now, sleep })
    await rl.acquire('acc-1')
    await rl.acquire('acc-1')
    await rl.acquire('acc-2')
    await expect(rl.acquire('acc-1')).rejects.toMatchObject({
      name: 'BudgetExhaustedError',
      bucket: 'acc-1',
      limit: 2,
      resetsAt: '2026-09-25T00:00:00.000Z',
    })
    expect(rl.usage()).toEqual({ 'acc-1': 2, 'acc-2': 1 })
  })
  it('ledger persists across instances and resets on a new UTC day', async () => {
    const path = ledger()
    await new RateLimiter({ ledgerPath: path, maxCallsPerDay: 1, now, sleep }).acquire('a')
    await expect(
      new RateLimiter({ ledgerPath: path, maxCallsPerDay: 1, now, sleep }).acquire('a'),
    ).rejects.toMatchObject({ name: 'BudgetExhaustedError' })
    t = Date.parse('2026-09-25T00:00:01Z')
    await new RateLimiter({ ledgerPath: path, maxCallsPerDay: 1, now, sleep }).acquire('a')
  })
  it('enforces minIntervalMs between calls', async () => {
    slept.length = 0
    const rl = new RateLimiter({ ledgerPath: ledger(), minIntervalMs: 250, now, sleep })
    await rl.acquire('a')
    await rl.acquire('a')
    expect(slept).toEqual([250])
  })
  it('fails closed on a ledger it cannot parse, rather than resetting the budget', async () => {
    t = Date.parse('2026-09-24T10:00:00Z')
    for (const bad of ['not json', '[]', '{"day":"2026-09-24"}', '{"day":1,"buckets":{}}']) {
      const path = ledger()
      writeFileSync(path, bad)
      const rl = new RateLimiter({ ledgerPath: path, maxCallsPerDay: 5, now, sleep })
      await expect(rl.acquire('a'), bad).rejects.toThrow(/corrupt rate-limit ledger/)
      await expect(rl.acquire('a'), bad).rejects.toThrow(path)
      // usage() reads the same file and must not report an empty budget either.
      expect(() => new RateLimiter({ ledgerPath: path, now, sleep }).usage(), bad).toThrow(
        /corrupt rate-limit ledger/,
      )
    }
  })

  it('writes the ledger atomically and leaves no .tmp behind', async () => {
    t = Date.parse('2026-09-24T10:00:00Z')
    const path = ledger()
    const rl = new RateLimiter({ ledgerPath: path, now, sleep })
    await rl.acquire('a')
    expect(existsSync(path)).toBe(true)
    expect(existsSync(`${path}.tmp`)).toBe(false)
  })

  it('usage() reports the persisted ledger without acquiring, and only for today', async () => {
    t = Date.parse('2026-09-24T10:00:00Z')
    const path = ledger()
    await new RateLimiter({ ledgerPath: path, now, sleep }).acquire('a')

    // a fully cached run never acquires, but still reports today's budget
    expect(new RateLimiter({ ledgerPath: path, now, sleep }).usage()).toEqual({ a: 1 })
    // a missing ledger is not an error
    expect(new RateLimiter({ ledgerPath: ledger(), now, sleep }).usage()).toEqual({})

    t = Date.parse('2026-09-25T10:00:00Z')
    expect(new RateLimiter({ ledgerPath: path, now, sleep }).usage()).toEqual({})
  })
})
