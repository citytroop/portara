import { describe, expect, it } from 'vitest'

import {
  checkTransforms,
  compileTransforms,
  transformCatalog,
  TRANSFORM_STEP_KINDS,
} from '../src/index.js'

describe('checkTransforms', () => {
  it('accepts one well-formed step of each kind', () => {
    expect(
      checkTransforms([
        { map: { amount: { cast: 'decimal', locale: 'el', scale: 2 } } },
        { filter: "amount != '0.00'" },
        { derive: { isDebit: 'number(amount) < 0' } },
        { lookup: { field: 'merchant', into: 'category', table: { TESCO: 'groceries' } } },
        { rules: [{ when: "merchant|lower|contains('tesco')", set: { category: 'groceries' } }] },
        { script: './steps/dedupe.mjs' },
      ]),
    ).toEqual([])
  })
  it('rejects an unknown kind, a two-key entry and a malformed llm-classify, each at its pointer', () => {
    const issues = checkTransforms([
      { mop: {} },
      { filter: 'x', map: {} },
      { 'llm-classify': { field: 'x' } },
    ])
    expect(issues[0]?.path).toBe('/transforms/0')
    expect(issues[1]?.path).toBe('/transforms/1')
    const llm = issues.slice(2)
    expect(llm.length).toBeGreaterThan(0)
    expect(llm.every((i) => i.path.startsWith('/transforms/2/llm-classify'))).toBe(true)
    expect(llm.map((i) => i.keyword)).toEqual(
      expect.arrayContaining(['additionalProperties', 'required']),
    )
    expect(issues.some((i) => i.message.includes('M7'))).toBe(false)
  })
  it('accepts the spec example and reports a forbidden send field at its pointer', () => {
    expect(
      checkTransforms([
        {
          'llm-classify': {
            instructions: './classify.md',
            send: ['description', 'counterparty.name'],
          },
        },
      ]),
    ).toEqual([])
    const issues = checkTransforms([
      {
        'llm-classify': {
          instructions: './c.md',
          send: ['description', 'counterparty.iban', 'accountId'],
        },
      },
    ])
    expect(issues.map((i) => i.path)).toEqual([
      '/transforms/0/llm-classify/send/1',
      '/transforms/0/llm-classify/send/2',
    ])
    expect(issues[0]?.message).toBe('send field "counterparty.iban" is never sent to a model')
    expect(issues[0]?.keyword).toBe('forbidden')
  })
  it('normalises segments before the check: case, underscores, hyphens and spaces', () => {
    const fields = [
      'counterparty.account_number',
      'Counterparty.IBAN',
      'sort_code',
      'card-number',
      'counterparty.BIC',
      'Swift',
      'account id',
    ]
    const issues = checkTransforms([{ 'llm-classify': { instructions: './c.md', send: fields } }])
    expect(issues.map((i) => i.path)).toEqual(
      fields.map((_, j) => `/transforms/0/llm-classify/send/${String(j)}`),
    )
    expect(issues.every((i) => i.keyword === 'forbidden')).toBe(true)
    expect(issues[0]?.message).toBe(
      'send field "counterparty.account_number" is never sent to a model',
    )
    expect(
      checkTransforms([
        {
          'llm-classify': {
            instructions: './c.md',
            send: ['counterparty.name', 'description', 'merchant_category'],
          },
        },
      ]),
    ).toEqual([])
  })
  it('refuses wildcard and empty segments in send', () => {
    const issues = checkTransforms([
      { 'llm-classify': { instructions: './c.md', send: ['*', 'a..b', 'x.*', 'Meta.id'] } },
    ])
    expect(issues.map((i) => i.path)).toEqual([
      '/transforms/0/llm-classify/send/0',
      '/transforms/0/llm-classify/send/1',
      '/transforms/0/llm-classify/send/2',
      '/transforms/0/llm-classify/send/3',
    ])
  })
  it('requires instructions and send, and refuses two open-mode steps', () => {
    expect(checkTransforms([{ 'llm-classify': {} }]).map((i) => i.path)).toEqual([
      '/transforms/0/llm-classify/instructions',
      '/transforms/0/llm-classify/send',
    ])
    const two = checkTransforms([
      { 'llm-classify': { instructions: 'a.md', send: ['description'] } },
      { 'llm-classify': { instructions: 'b.md', send: ['description'] } },
    ])
    expect(two).toEqual([
      {
        path: '/transforms/1/llm-classify',
        message:
          'only one llm-classify step may run without a taxonomy (both would write categories.discovered.yml)',
        keyword: 'open-mode',
      },
    ])
    expect(
      checkTransforms([
        { 'llm-classify': { instructions: 'a.md', send: ['description'] } },
        { 'llm-classify': { instructions: 'b.md', send: ['description'], taxonomy: 't.yml' } },
        { 'llm-classify': { instructions: 'c.md', send: ['description'], taxonomy: 'u.yml' } },
      ]),
    ).toEqual([])
  })
  it('escapes the field name in the expression-exclusivity pointer', () => {
    const issues = checkTransforms([
      { map: { 'Amount/Fee': { expression: '1', cast: 'integer' } } },
    ])
    expect(issues[0]?.path).toBe('/transforms/0/map/Amount~1Fee/expression')
  })
  it('rejects bad params at the param pointer', () => {
    const issues = checkTransforms([{ map: { amount: { cast: 'money' } } }])
    expect(issues[0]?.path).toBe('/transforms/0/map/amount/cast')
  })
  it('rejects expression combined with from/cast', () => {
    const issues = checkTransforms([{ map: { a: { expression: '1', cast: 'integer' } } }])
    expect(issues).toHaveLength(1)
  })
  it('rejects lookup with both or neither of table/file', () => {
    expect(checkTransforms([{ lookup: { field: 'a' } }])).toHaveLength(1)
    expect(checkTransforms([{ lookup: { field: 'a', table: {}, file: 'x.csv' } }])).toHaveLength(1)
  })
  it('catalog covers every kind with schema and example', () => {
    expect(transformCatalog.map((d) => d.kind)).toEqual([...TRANSFORM_STEP_KINDS])
    for (const d of transformCatalog) {
      expect(d.description.length).toBeGreaterThan(0)
      expect(checkTransforms([{ [d.kind]: d.example[d.kind] } as never])).toEqual([])
    }
  })
})

describe('compileTransforms', () => {
  it('reports a bad map expression at the step pointer', async () => {
    const res = await compileTransforms([{ map: { x: { expression: '1 +' } } }], {
      baseDir: '/tmp',
    })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.errors[0]?.path).toBe('/transforms/0/map')
  })
})

describe('compileTransforms lookup', () => {
  it('reports a duplicate-key lookup file at the step pointer', async () => {
    const { mkdtemp, writeFile } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const dir = await mkdtemp(join(tmpdir(), 'lookup-c-'))
    await writeFile(join(dir, 'dup.csv'), 'k,v\na,1\na,2\n')
    const res = await compileTransforms([{ lookup: { field: 'k', file: 'dup.csv' } }], {
      baseDir: dir,
    })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.errors[0]?.path).toBe('/transforms/0/lookup')
  })
})

describe('compileTransforms rules', () => {
  it('reports an invalid rules file shape (map instead of array) at the step pointer', async () => {
    const { mkdtemp, writeFile } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const dir = await mkdtemp(join(tmpdir(), 'rules-c-'))
    await writeFile(join(dir, 'bad.yml'), 'when: "true"\nset: { x: 1 }\n')
    const res = await compileTransforms([{ rules: 'bad.yml' }], {
      baseDir: dir,
    })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.errors[0]?.path).toBe('/transforms/0/rules')
  })
})
