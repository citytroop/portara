import { describe, expect, it } from 'vitest'

import { LlmConfigError, NEEDS_REVIEW, resolveFlags } from '../src/index.js'

describe('resolveFlags', () => {
  it('gives needs-review alone when nothing is declared', () => {
    expect(resolveFlags().map((f) => f.name)).toEqual([NEEDS_REVIEW])
    expect(resolveFlags({}).map((f) => f.name)).toEqual(['needs-review'])
  })
  it('keeps the declared order, trims meanings and appends needs-review', () => {
    expect(resolveFlags({ urgent: ' today ', 'follow-up': 'later' })).toEqual([
      { name: 'urgent', meaning: 'today' },
      { name: 'follow-up', meaning: 'later' },
      { name: 'needs-review', meaning: 'a person should look at this row before it is relied on' },
    ])
  })
  it('lets a declared needs-review replace the built-in meaning, without a duplicate', () => {
    expect(resolveFlags({ 'needs-review': 'ask finance', spam: 'junk' })).toEqual([
      { name: 'needs-review', meaning: 'ask finance' },
      { name: 'spam', meaning: 'junk' },
    ])
  })
  it('refuses a bad name and an empty or multi-line meaning', () => {
    expect(() => resolveFlags({ Urgent: 'x' })).toThrow(LlmConfigError)
    expect(() => resolveFlags({ 'a b': 'x' })).toThrow(/lower-case letters, digits and dashes/)
    expect(() => resolveFlags({ ok: '' })).toThrow(/needs a meaning/)
    expect(() => resolveFlags({ ok: 'one\ntwo' })).toThrow(/needs a meaning/)
    expect(() => resolveFlags({ ok: 3 as unknown as string })).toThrow(/needs a meaning/)
  })
})
