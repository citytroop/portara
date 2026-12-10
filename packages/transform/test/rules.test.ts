import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { buildRulesStep } from '../src/steps/rules.js'
import { ctx, row } from './helpers.js'

const rules = [
  { when: "merchant|lower|contains('tesco express')", set: { category: 'convenience' } },
  { when: "merchant|lower|contains('tesco')", set: { category: 'groceries' } },
  { when: 'true', set: { category: 'uncategorised' } },
]

describe('rules', () => {
  it('first match wins, in order', async () => {
    const step = await buildRulesStep('4:rules', rules as never, { baseDir: '.' })
    const out = await step.apply(
      [
        row({ merchant: 'TESCO EXPRESS 42' }, 'a'),
        row({ merchant: 'Tesco Athens' }, 'b'),
        row({ merchant: 'EFKA' }, 'c'),
      ],
      ctx,
    )
    expect(out.ok.map((r) => r.payload['category'])).toEqual([
      'convenience',
      'groceries',
      'uncategorised',
    ])
  })
  it('loads the same rules from a YAML file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rules-'))
    await writeFile(
      join(dir, 'r.yml'),
      `- when: "merchant|lower|contains('tesco')"\n  set: { category: groceries }\n`,
    )
    const step = await buildRulesStep('4:rules', 'r.yml', { baseDir: dir })
    const out = await step.apply([row({ merchant: 'tesco' })], ctx)
    expect(out.ok[0]?.payload['category']).toBe('groceries')
  })
  it('no match leaves the row unchanged', async () => {
    const step = await buildRulesStep('4:rules', [rules[0]] as never, { baseDir: '.' })
    const out = await step.apply([row({ merchant: 'EFKA' })], ctx)
    expect(out.ok[0]?.payload).toEqual({ merchant: 'EFKA' })
  })
  it('when expression that throws results in terminal failure with rule index', async () => {
    const throwingRules = [
      { when: "m|matches('a','g')", set: { x: 1 } }, // bad flags
    ]
    const step = await buildRulesStep('4:rules', throwingRules as never, { baseDir: '.' })
    const out = await step.apply([row({ m: 'abc' })], ctx)
    expect(out.failed).toHaveLength(1)
    expect(out.failed[0]?.errorClass).toBe('terminal')
    expect(out.failed[0]?.message).toBe('rules[0] failed')
    expect(out.ok).toHaveLength(0)
  })
  it('invalid rules file shape (map instead of array) becomes compile error', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rules-bad-'))
    await writeFile(join(dir, 'bad.yml'), `when: "true"\nset: { x: 1 }\n`) // map, not array
    try {
      await buildRulesStep('4:rules', 'bad.yml', { baseDir: dir })
      expect.fail('should have thrown')
    } catch (e) {
      expect(e).toBeInstanceOf(Error)
      expect((e as Error).message).toMatch(/bad\.yml/)
    }
  })
})
