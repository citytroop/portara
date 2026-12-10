import type { EngineContext, JsonObject, RowEnvelope } from '@portara-io/core'
import type { ClassifyProvider, ClassifyResponse, RawAnswer } from '@portara-io/llm'

import { noopLogger } from '@portara-io/core'
import {
  AuthRequiredError,
  FixtureProvider,
  LlmConfigError,
  parseTaxonomy,
  ProviderRefusalError,
  ProviderUnavailableError,
  ScriptedProvider,
} from '@portara-io/llm'
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { buildLlmClassifyStep, markUnclassified, pickPath } from '../src/steps/llm-classify.js'
import { row } from './helpers.js'

const SEND = ['description', 'counterparty.name', 'amount']
const TAXONOMY = `- Expenses:
    - Entertainment
    - Travel: [Flights, Hotels, Local transport]
    - Software services
- Cash inflows:
    - Client payments
`

const answer = (over: Partial<Omit<RawAnswer, 'index'>> = {}): Omit<RawAnswer, 'index'> => ({
  categoryGroup: 'Expenses',
  category: 'Travel',
  categoryDetail: 'Hotels',
  confidence: 0.9,
  note: 'hotel',
  flags: [],
  ...over,
})
const usage = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }
const resp = (answers: unknown[], truncated = false): ClassifyResponse => ({
  answers: answers as RawAnswer[],
  usage: { ...usage },
  truncated,
})
const at = (index: number, a: Omit<RawAnswer, 'index'> = answer()): RawAnswer => ({ index, ...a })

/** A scripted provider that reports itself as the real one (the kind the cache tags entries with). */
function anthropicLike(script: (ClassifyResponse | Error)[]): ClassifyProvider & { calls: number } {
  const inner = new ScriptedProvider(script)
  return {
    kind: 'anthropic',
    get calls() {
      return inner.calls
    },
    classify: (req) => inner.classify(req),
  }
}

let dir: string
let work: string
let ctx: EngineContext

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'portara-llm-base-'))
  work = await mkdtemp(join(tmpdir(), 'portara-llm-work-'))
  await writeFile(join(dir, 'classify.md'), 'We are a consultancy. Hotels are travel.\n')
  await writeFile(join(dir, 'categories.yml'), TAXONOMY)
  ctx = { runId: 'r', sourceId: 's', workDir: work, now: () => new Date(0), logger: noopLogger }
})

async function build(provider: ClassifyProvider | undefined, extra: JsonObject = {}) {
  return buildLlmClassifyStep(
    '1:llm-classify',
    { instructions: 'classify.md', taxonomy: 'categories.yml', send: SEND, ...extra } as never,
    provider === undefined ? { baseDir: dir } : { baseDir: dir, llm: { provider } },
  )
}

const tx = (description: string, key = description, extra: JsonObject = {}): RowEnvelope =>
  row(
    {
      description,
      counterparty: { name: `${description} Ltd`, iban: 'GR00' },
      amount: -10,
      ...extra,
    },
    key,
  )

const cacheFiles = async (): Promise<string[]> => {
  try {
    return (await readdir(join(work, 'llm-cache'))).filter((f) => f.endsWith('.json'))
  } catch {
    return []
  }
}

const UNCLASSIFIED_NULLS = {
  categoryGroup: null,
  category: null,
  categoryDetail: null,
  categoryConfidence: null,
  categoryMethod: 'unclassified',
}

describe('pickPath and markUnclassified', () => {
  it('pickPath walks own properties only', () => {
    const payload = JSON.parse('{"a":{"b":1},"c":null}') as JsonObject
    expect(pickPath(payload, 'a.b')).toBe(1)
    expect(pickPath(payload, 'c')).toBeNull()
    expect(pickPath(payload, 'a.x')).toBeUndefined()
    expect(pickPath(payload, 'c.d')).toBeUndefined()
    expect(pickPath(payload, 'constructor')).toBeUndefined()
    expect(pickPath(payload, 'a.constructor')).toBeUndefined()
  })

  it('markUnclassified sets the four nulls, method, note and needs-review, keeping existing string flags', () => {
    const r = row({ description: 'x', flags: ['fee', 3] })
    const out = markUnclassified(r, 'why')
    expect(out.payload).toEqual({
      description: 'x',
      ...UNCLASSIFIED_NULLS,
      categoryNote: 'why',
      flags: ['fee', 'needs-review'],
    })
    expect(out.meta).toBe(r.meta)
    expect(r.payload['flags']).toEqual(['fee', 3])
  })
})

describe('llm-classify', () => {
  it('contract: ok + failed = in, meta untouched, rows with a category are never sent', async () => {
    const provider = new ScriptedProvider([resp([at(0), at(1)])])
    const step = await build(provider)
    const rows = [
      tx('Hilton', 'a'),
      tx('Ritz', 'b'),
      tx('Tesco', 'c', { category: 'Groceries' }),
      tx('Aegean', 'd', { category: null }),
    ]
    const metaBefore = JSON.stringify(rows.map((r) => r.meta))
    const out = await step.apply(rows, ctx)
    expect(out.ok.length + out.failed.length).toBe(rows.length)
    expect(out.failed).toEqual([])
    expect(JSON.stringify(out.ok.map((r) => r.meta))).toBe(metaBefore)
    expect(out.ok.map((r) => r.meta.idempotencyKey)).toEqual(['a', 'b', 'c', 'd'])
    expect(provider.calls).toBe(1)
    const sent = provider.requests[0]?.items ?? []
    expect(sent).toHaveLength(3)
    expect(sent.some((s) => s['description'] === 'Tesco')).toBe(false)
    // only the allow-listed paths, in send order
    expect(Object.keys(sent[0] ?? {})).toEqual(SEND)
    expect(JSON.stringify(provider.requests[0]?.user)).not.toContain('GR00')
    expect(out.ok[2]).toBe(rows[2])
    expect(out.ok[0]?.payload).toMatchObject({
      categoryGroup: 'Expenses',
      category: 'Travel',
      categoryDetail: 'Hotels',
      categoryConfidence: 0.9,
      categoryMethod: 'llm',
      categoryNote: 'hotel',
      flags: [],
    })
  })

  it('ten identical rows are one item; the second apply makes zero calls (cache hit) and gives identical payloads', async () => {
    const provider = new ScriptedProvider([resp([at(0)])])
    const step = await build(provider)
    const rows = Array.from({ length: 10 }, (_, i) => tx('Hilton', `k${i}`))
    const first = await step.apply(rows, ctx)
    expect(provider.requests[0]?.items).toHaveLength(1)
    const second = await step.apply(rows, ctx)
    expect(provider.calls).toBe(1)
    expect(JSON.stringify(second.ok)).toBe(JSON.stringify(first.ok))
    expect(step.report?.()).toMatchObject({ calls: 1, sent: 1, cacheHits: 1, unclassified: 0 })
  })

  it('a row with no send field present is marked unclassified (four nulls, categoryMethod, note, needs-review) and stays ok, without a call', async () => {
    const provider = new ScriptedProvider([])
    const step = await build(provider)
    const out = await step.apply([row({ other: 1 }, 'a')], ctx)
    expect(provider.calls).toBe(0)
    expect(out.failed).toEqual([])
    expect(out.ok[0]?.payload).toEqual({
      other: 1,
      ...UNCLASSIFIED_NULLS,
      categoryNote: 'no send field present',
      flags: ['needs-review'],
    })
  })

  it('a when that throws fails that row terminal; a when on an absent field passes the row through', async () => {
    const provider = new ScriptedProvider([resp([at(0)])])
    const step = await build(provider, { when: "description|matches('[')" })
    const out = await step.apply([tx('Hilton', 'a')], ctx)
    expect(out.ok).toEqual([])
    expect(out.failed).toHaveLength(1)
    expect(out.failed[0]).toMatchObject({
      stepId: '1:llm-classify',
      errorClass: 'terminal',
      message: 'llm-classify when failed',
    })

    const pass = await build(provider, { when: "missing == 'x'" })
    const r = tx('Hilton', 'b')
    const out2 = await pass.apply([r], ctx)
    expect(out2.ok).toEqual([r])
    expect(out2.ok[0]).toBe(r)
    expect(provider.calls).toBe(0)
  })

  it('closed mode: a category outside the taxonomy marks the row unclassified with the resolvePath error as the note; folded spelling is accepted and normalised', async () => {
    const provider = new ScriptedProvider([
      resp([
        at(0, answer({ category: 'Meals', categoryDetail: null })),
        at(
          1,
          answer({ categoryGroup: 'expenses', category: '  TRAVEL ', categoryDetail: 'hotels' }),
        ),
      ]),
    ])
    const step = await build(provider)
    // sorted by canonical JSON: Aegean before Hilton
    const out = await step.apply([tx('Aegean', 'a'), tx('Hilton', 'b')], ctx)
    expect(out.failed).toEqual([])
    expect(out.ok[0]?.payload).toMatchObject({
      ...UNCLASSIFIED_NULLS,
      categoryNote: 'category "Meals" is not under group "Expenses"',
      flags: ['needs-review'],
    })
    expect(out.ok[1]?.payload).toMatchObject({
      categoryGroup: 'Expenses',
      category: 'Travel',
      categoryDetail: 'Hotels',
      categoryMethod: 'llm',
    })
  })

  it('missing index → note "no answer from the model"; truncated → note names batchSize; duplicate index → "duplicate answer"; all three rows are ok, none failed', async () => {
    const provider = new ScriptedProvider([resp([at(1), at(2), at(2)]), resp([], true)])
    const step = await build(provider, { batchSize: 3 })
    const rows = [tx('A1', 'a'), tx('A2', 'b'), tx('A3', 'c'), tx('A4', 'd')]
    const out = await step.apply(rows, ctx)
    expect(out.failed).toEqual([])
    expect(out.ok).toHaveLength(4)
    expect(out.ok.map((r) => r.payload['categoryNote'])).toEqual([
      'no answer from the model',
      'hotel',
      'duplicate answer',
      'answer truncated by max_tokens: lower batchSize',
    ])
    expect(out.ok[2]?.payload).toMatchObject(UNCLASSIFIED_NULLS)
  })

  it('low confidence: unclassified (default) → marked, note carries the threshold and the proposed path; flag → the answer is kept with needs-review and categoryConfidence', async () => {
    const low = answer({ confidence: 0.42, flags: ['unusual'] })
    const p1 = new ScriptedProvider([resp([at(0, low)])])
    const declared = { flags: { unusual: 'out of the ordinary for this data set' } }
    const out1 = await (await build(p1, declared)).apply([tx('Hilton')], ctx)
    expect(out1.ok[0]?.payload).toMatchObject({
      ...UNCLASSIFIED_NULLS,
      categoryNote: 'low confidence 0.42 < 0.7; model proposed Expenses > Travel > Hotels: hotel',
      flags: ['needs-review'],
    })

    const noDetail = answer({
      category: 'Software services',
      categoryDetail: null,
      confidence: 0.5,
    })
    const p2 = new ScriptedProvider([resp([at(0, noDetail)])])
    const out2 = await (await build(p2, { cache: false })).apply([tx('Github')], ctx)
    expect(out2.ok[0]?.payload['categoryNote']).toBe(
      'low confidence 0.5 < 0.7; model proposed Expenses > Software services: hotel',
    )

    const p3 = new ScriptedProvider([resp([at(0, low)])])
    const out3 = await (
      await build(p3, { ...declared, onLowConfidence: 'flag', cache: false })
    ).apply([tx('Hilton', 'k', { flags: ['fee'] })], ctx)
    expect(out3.ok[0]?.payload).toMatchObject({
      categoryGroup: 'Expenses',
      category: 'Travel',
      categoryDetail: 'Hotels',
      categoryConfidence: 0.42,
      categoryMethod: 'llm',
      categoryNote: 'hotel',
      flags: ['fee', 'unusual', 'needs-review'],
    })
  })

  it('flags: a declared flag reaches the prompt and the answer schema and is kept; an undeclared one marks the row; needs-review is always allowed', async () => {
    const flagged = (f: string) => resp([at(0, answer({ flags: [f] }))])
    const p1 = new ScriptedProvider([flagged('urgent')])
    const step = await build(p1, { flags: { urgent: 'needs an answer today' }, cache: false })
    const out1 = await step.apply([tx('Hilton')], ctx)
    expect(out1.ok[0]?.payload).toMatchObject({ categoryMethod: 'llm', flags: ['urgent'] })
    const req = p1.requests[0]
    expect(req?.system).toContain('- urgent: needs an answer today')
    expect(JSON.stringify(req?.schema)).toContain('"enum":["urgent","needs-review"]')

    const p2 = new ScriptedProvider([flagged('urgent')])
    const out2 = await (await build(p2, { cache: false })).apply([tx('Hilton')], ctx)
    expect(out2.ok[0]?.payload).toMatchObject({
      ...UNCLASSIFIED_NULLS,
      categoryNote: 'flag "urgent" is not one of needs-review',
      flags: ['needs-review'],
    })

    const p3 = new ScriptedProvider([flagged('needs-review')])
    const out3 = await (await build(p3, { cache: false })).apply([tx('Hilton')], ctx)
    expect(out3.ok[0]?.payload).toMatchObject({ categoryMethod: 'llm', flags: ['needs-review'] })
  })

  it('flags: a bad name or an empty or multi-line meaning is a configuration error at build time', async () => {
    await expect(build(undefined, { flags: { 'Not OK': 'x' } })).rejects.toThrow(
      'flag name "Not OK" must be lower-case letters, digits and dashes',
    )
    await expect(build(undefined, { flags: { odd: '  ' } })).rejects.toThrow(
      'flag "odd" needs a meaning',
    )
    await expect(build(undefined, { flags: { odd: 'a\nb' } })).rejects.toThrow(
      'flag "odd" needs a meaning',
    )
  })

  it('ProviderUnavailableError marks every row of that call unclassified ("provider unavailable: 429"), counts one failedCall, and the other call proceeds', async () => {
    const provider = new ScriptedProvider([resp([at(0)]), new ProviderUnavailableError('429', 429)])
    const step = await build(provider, { batchSize: 1 })
    const out = await step.apply([tx('A1', 'a'), tx('A2', 'b'), tx('A2', 'c')], ctx)
    expect(provider.calls).toBe(2)
    expect(out.failed).toEqual([])
    expect(out.ok[0]?.payload['categoryMethod']).toBe('llm')
    for (const r of out.ok.slice(1)) {
      expect(r.payload).toMatchObject({
        ...UNCLASSIFIED_NULLS,
        categoryNote: 'provider unavailable: 429',
      })
    }
    expect(step.report?.()).toMatchObject({ calls: 1, failedCalls: 1, unclassified: 2 })
    expect(await cacheFiles()).toHaveLength(1)
  })

  it('ProviderRefusalError marks the call unclassified with the category in the note', async () => {
    const provider = new ScriptedProvider([new ProviderRefusalError('cyber')])
    const step = await build(provider)
    const out = await step.apply([tx('A1')], ctx)
    expect(out.ok[0]?.payload).toMatchObject({
      ...UNCLASSIFIED_NULLS,
      categoryNote: 'model refused the batch (category: cyber)',
    })
    expect(step.report?.()).toMatchObject({ failedCalls: 1, unclassified: 1 })
  })

  it('a marked row is never cached and is asked again on the next apply; a bad-shape answer is cached and marks the row again with zero calls', async () => {
    const missing = new ScriptedProvider([resp([]), resp([at(0)])])
    const s1 = await build(missing)
    const a = await s1.apply([tx('A1')], ctx)
    expect(a.ok[0]?.payload['categoryNote']).toBe('no answer from the model')
    expect(await cacheFiles()).toHaveLength(0)
    const b = await s1.apply([tx('A1')], ctx)
    expect(missing.calls).toBe(2)
    expect(b.ok[0]?.payload['categoryMethod']).toBe('llm')

    const bad = new ScriptedProvider([resp([at(0, answer({ confidence: 7 }))])])
    const s2 = await build(bad)
    const c = await s2.apply([tx('B1')], ctx)
    expect(c.ok[0]?.payload['categoryNote']).toBe('confidence 7 is not between 0 and 1')
    const s3 = await build(new ScriptedProvider([]))
    const d = await s3.apply([tx('B1')], ctx)
    expect(d.ok[0]?.payload['categoryNote']).toBe('confidence 7 is not between 0 and 1')
    expect(s3.report?.()).toMatchObject({ calls: 0, cacheHits: 1, unclassified: 1 })
  })

  it('report().unclassified counts the marked rows of this apply', async () => {
    const provider = new ScriptedProvider([resp([at(0)])])
    const step = await build(provider)
    await step.apply([tx('A1', 'a'), tx('A2', 'b'), tx('A2', 'c'), row({ x: 1 }, 'd')], ctx)
    expect(step.report?.()).toMatchObject({ calls: 1, sent: 2, unclassified: 3 })
    expect(step.report?.()).not.toHaveProperty('discovered')
  })

  it('every returned answer is cached before rows are updated: a throw injected after the call still leaves cache files', async () => {
    const provider = new ScriptedProvider([
      resp([at(0), { index: 1, flags: 'oops' }, null, { index: 9 }]),
    ])
    const step = await build(provider, { batchSize: 2 })
    // A1 and A2 go in the first call; A3 in a second call the exhausted script rejects
    await expect(step.apply([tx('A1'), tx('A2'), tx('A3')], ctx)).rejects.toThrow(
      'scripted provider exhausted',
    )
    expect(await cacheFiles()).toHaveLength(2)
    const again = await build(new ScriptedProvider([resp([at(0)])]))
    const out = await again.apply([tx('A1'), tx('A2'), tx('A3')], ctx)
    expect(out.ok.map((r) => r.payload['categoryNote'])).toEqual([
      'hotel',
      'categoryGroup is not a string',
      'hotel',
    ])
  })

  it('a corrupt cache file is a miss with a warning, and the next put overwrites it', async () => {
    const warnings: string[] = []
    ctx = { ...ctx, logger: { ...noopLogger, warn: (m: string) => warnings.push(m) } }
    const first = await build(new ScriptedProvider([resp([at(0)])]))
    await first.apply([tx('A1')], ctx)
    const [file] = await cacheFiles()
    await writeFile(join(work, 'llm-cache', file ?? ''), '{not json')
    const provider = new ScriptedProvider([resp([at(0)])])
    const out = await (await build(provider)).apply([tx('A1')], ctx)
    expect(provider.calls).toBe(1)
    expect(out.ok[0]?.payload['categoryMethod']).toBe('llm')
    expect(warnings).toHaveLength(1)
    expect(JSON.parse(await readFile(join(work, 'llm-cache', file ?? ''), 'utf8'))).toHaveProperty(
      'answer',
    )
  })

  it('open mode: names fold onto the first spelling, the running list is passed to the next call, and finish() writes categories.discovered.yml that parseTaxonomy accepts', async () => {
    const provider = new ScriptedProvider([
      resp([
        at(0, answer({ categoryGroup: 'Travel costs', category: 'Hotels', categoryDetail: null })),
      ]),
      resp([
        at(0, answer({ categoryGroup: 'travel  COSTS', category: 'hotels', categoryDetail: null })),
      ]),
      resp([
        at(0, answer({ categoryGroup: 'Office', category: 'Software', categoryDetail: 'SaaS' })),
      ]),
    ])
    const step = await buildLlmClassifyStep(
      '2:llm-classify',
      { instructions: 'classify.md', send: SEND, batchSize: 1 } as never,
      { baseDir: dir, llm: { provider } },
    )
    const out = await step.apply([tx('A1', 'a'), tx('A2', 'b'), tx('A3', 'c'), tx('A3', 'd')], ctx)
    expect(provider.requests[0]?.user).not.toContain('Names already in use')
    expect(provider.requests[1]?.user).toContain('Travel costs > Hotels')
    expect(provider.requests[0]?.schema).not.toHaveProperty(
      'properties.answers.items.properties.categoryGroup.enum',
    )
    expect(out.ok.map((r) => r.payload['categoryGroup'])).toEqual([
      'Travel costs',
      'Travel costs',
      'Office',
      'Office',
    ])
    expect(step.report?.()?.discovered).toEqual([
      'Office',
      'Office > Software',
      'Office > Software > SaaS',
      'Travel costs',
      'Travel costs > Hotels',
    ])
    await step.finish?.(ctx)
    const text = await readFile(join(dir, 'categories.discovered.yml'), 'utf8')
    expect(text.split('\n')[0]).toBe(
      '# Discovered by llm-classify (2:llm-classify): 4 rows. Review, edit, then reference this file as taxonomy: to close the list.',
    )
    expect(text).toContain('# 2 rows')
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}/)
    const t = parseTaxonomy(text)
    expect(t.groups.map((g) => g.name)).toEqual(['Office', 'Travel costs'])
    expect(t.groups[0]?.categories[0]).toEqual({ name: 'Software', details: ['SaaS'] })
  })

  const openStep = (provider: ClassifyProvider) =>
    buildLlmClassifyStep(
      '2:llm-classify',
      { instructions: 'classify.md', send: SEND, batchSize: 1 } as never,
      { baseDir: dir, llm: { provider } },
    )

  it('open mode: a name already used at another place is not adopted; the row is marked and the discovered file still parses', async () => {
    const other = (category: string) =>
      answer({ categoryGroup: 'Expenses', category, categoryDetail: 'Other' })
    const provider = new ScriptedProvider([
      resp([at(0, other('Travel'))]),
      resp([at(0, other('Software'))]),
      resp([
        at(0, answer({ categoryGroup: 'Office', category: 'EXPENSES', categoryDetail: null })),
      ]),
      resp([at(0, answer({ categoryGroup: 'Misc', category: 'misc', categoryDetail: null }))]),
    ])
    const step = await openStep(provider)
    const out = await step.apply([tx('A1'), tx('A2'), tx('A3'), tx('A4')], ctx)
    expect(out.failed).toEqual([])
    expect(out.ok[0]?.payload).toMatchObject({ category: 'Travel', categoryDetail: 'Other' })
    expect(out.ok.slice(1).map((r) => r.payload['categoryNote'])).toEqual([
      'name "other" is already used at another place in the discovered taxonomy',
      'name "expenses" is already used at another place in the discovered taxonomy',
      'name "misc" is already used at another place in the discovered taxonomy',
    ])
    expect(out.ok[1]?.payload).toMatchObject(UNCLASSIFIED_NULLS)
    expect(step.report?.()).toMatchObject({ unclassified: 3 })
    await step.finish?.(ctx)
    const t = parseTaxonomy(await readFile(join(dir, 'categories.discovered.yml'), 'utf8'))
    expect(t.groups).toEqual([
      { name: 'Expenses', categories: [{ name: 'Travel', details: ['Other'] }] },
    ])
    // the clashing answer is cached as returned: a rerun marks the same row with zero calls
    const rerun = await openStep(new ScriptedProvider([]))
    const again = await rerun.apply([tx('A1'), tx('A2')], ctx)
    expect(again.ok[1]?.payload['categoryNote']).toBe(
      'name "other" is already used at another place in the discovered taxonomy',
    )
    expect(rerun.report?.()).toMatchObject({ calls: 0, cacheHits: 2 })
  })

  it('open mode: the same name reused at the same place still folds and classifies', async () => {
    const provider = new ScriptedProvider([
      resp([
        at(0, answer({ categoryGroup: 'Expenses', category: 'Travel', categoryDetail: 'Other' })),
      ]),
      resp([
        at(0, answer({ categoryGroup: 'expenses', category: 'TRAVEL', categoryDetail: ' other ' })),
      ]),
    ])
    const step = await openStep(provider)
    const out = await step.apply([tx('A1'), tx('A2')], ctx)
    expect(out.ok.map((r) => r.payload['categoryMethod'])).toEqual(['llm', 'llm'])
    expect(out.ok[1]?.payload).toMatchObject({
      categoryGroup: 'Expenses',
      category: 'Travel',
      categoryDetail: 'Other',
    })
    await step.finish?.(ctx)
    const text = await readFile(join(dir, 'categories.discovered.yml'), 'utf8')
    expect(parseTaxonomy(text).groups).toHaveLength(1)
    expect(text).toContain('- Other # 2 rows')
  })

  it('open mode: a draft still carrying its header line is regenerated', async () => {
    const target = join(dir, 'categories.discovered.yml')
    await writeFile(
      target,
      '# Discovered by llm-classify (old): 1 rows. stale\n- Stale: # 1 rows\n',
    )
    const step = await openStep(new ScriptedProvider([resp([at(0)])]))
    await step.apply([tx('A1')], ctx)
    await step.finish?.(ctx)
    const text = await readFile(target, 'utf8')
    expect(text).toContain('- Expenses: # 1 rows')
    expect(text).not.toContain('Stale')
    await expect(readFile(join(dir, 'categories.discovered.new.yml'), 'utf8')).rejects.toThrow()
  })

  it('open mode: a hand-edited draft (header removed) survives a rerun; the fresh draft goes to categories.discovered.new.yml', async () => {
    const target = join(dir, 'categories.discovered.yml')
    const first = await openStep(new ScriptedProvider([resp([at(0)])]))
    await first.apply([tx('A1')], ctx)
    await first.finish?.(ctx)
    const generated = await readFile(target, 'utf8')
    const edited = generated.split('\n').slice(1).join('\n').replace('Hotels', 'Accommodation')
    await writeFile(target, edited)
    const warnings: string[] = []
    const logCtx: EngineContext = {
      ...ctx,
      logger: { ...noopLogger, warn: (msg: string) => warnings.push(msg) },
    }
    const rerun = await openStep(new ScriptedProvider([]))
    await rerun.apply([tx('A1')], logCtx)
    await rerun.finish?.(logCtx)
    expect(await readFile(target, 'utf8')).toBe(edited)
    expect(await readFile(join(dir, 'categories.discovered.new.yml'), 'utf8')).toBe(generated)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('categories.discovered.yml')
    expect(warnings[0]).toContain('categories.discovered.new.yml')
  })

  it('closed mode finish() writes no file', async () => {
    const step = await build(new ScriptedProvider([resp([at(0)])]))
    await step.apply([tx('A1')], ctx)
    await step.finish?.(ctx)
    await expect(readFile(join(dir, 'categories.discovered.yml'), 'utf8')).rejects.toThrow()
  })

  describe('without a provider override', () => {
    let saved: string | undefined
    beforeEach(() => {
      saved = process.env['ANTHROPIC_API_KEY']
      delete process.env['ANTHROPIC_API_KEY']
    })
    afterEach(() => {
      if (saved !== undefined) process.env['ANTHROPIC_API_KEY'] = saved
    })

    it('no provider override and no key: the first miss throws AuthRequiredError and no cache file is written', async () => {
      const step = await build(undefined)
      await expect(step.apply([tx('A1')], ctx)).rejects.toBeInstanceOf(AuthRequiredError)
      expect(await cacheFiles()).toHaveLength(0)
    })

    it('a fully cached run needs no key', async () => {
      await (await build(anthropicLike([resp([at(0)])]))).apply([tx('A1')], ctx)
      const out = await (await build(undefined)).apply([tx('A1')], ctx)
      expect(out.ok[0]?.payload['categoryMethod']).toBe('llm')
    })
  })

  it('a cache entry written by a fixture or scripted run is a miss for the real provider', async () => {
    await (await build(new ScriptedProvider([resp([at(0)])]))).apply([tx('A1')], ctx)
    const [file] = await cacheFiles()
    expect(JSON.parse(await readFile(join(work, 'llm-cache', file ?? ''), 'utf8'))).toMatchObject({
      provider: 'scripted',
    })
    const real = anthropicLike([resp([at(0)])])
    const step = await build(real)
    const out = await step.apply([tx('A1')], ctx)
    expect(real.calls).toBe(1)
    expect(out.ok[0]?.payload['categoryMethod']).toBe('llm')
    expect(step.report?.()).toMatchObject({ calls: 1, cacheHits: 0 })
    // the real answer replaced the scripted one: a second real run is a hit
    const again = anthropicLike([])
    await (await build(again)).apply([tx('A1')], ctx)
    expect(again.calls).toBe(0)
    // a fixture or scripted run accepts any entry
    const scripted = new ScriptedProvider([])
    await (await build(scripted)).apply([tx('A1')], ctx)
    expect(scripted.calls).toBe(0)
  })

  it('send: a field that is a whole object fails the run with ConfigError before any call', async () => {
    const provider = new ScriptedProvider([resp([at(0)])])
    const step = await build(provider, { send: ['description', 'counterparty'] })
    const err: unknown = await step.apply([tx('A1', 'key-1')], ctx).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(LlmConfigError)
    expect((err as Error).name).toBe('ConfigError')
    expect((err as Error).message).toBe(
      'send field "counterparty" is an object on row key-1: send a leaf field such as counterparty.name',
    )
    expect(provider.calls).toBe(0)
    expect(await cacheFiles()).toHaveLength(0)
  })

  it('send: a leaf field under an object sends only that leaf', async () => {
    const provider = new ScriptedProvider([resp([at(0)])])
    const step = await build(provider, { send: ['counterparty.name'] })
    const out = await step.apply([tx('A1')], ctx)
    expect(out.ok[0]?.payload['categoryMethod']).toBe('llm')
    expect(provider.requests[0]?.items).toEqual([{ 'counterparty.name': 'A1 Ltd' }])
    expect(provider.requests[0]?.user).not.toContain('iban')
    expect(provider.requests[0]?.user).not.toContain('GR00')
  })

  it('cache: false makes two applies call twice', async () => {
    const provider = new ScriptedProvider([resp([at(0)]), resp([at(0)])])
    const step = await build(provider, { cache: false })
    await step.apply([tx('A1')], ctx)
    await step.apply([tx('A1')], ctx)
    expect(provider.calls).toBe(2)
    expect(await cacheFiles()).toHaveLength(0)
  })

  it('a FixtureProvider answers by matching the sent record', async () => {
    const path = join(dir, 'fixture.json')
    await writeFile(
      path,
      JSON.stringify({ answers: [{ match: { description: 'Hilton' }, answer: answer() }] }),
    )
    const provider = await FixtureProvider.fromFile(path)
    const out = await (await build(provider)).apply([tx('Hilton'), tx('Other')], ctx)
    expect(out.ok.map((r) => r.payload['categoryMethod'])).toEqual(['llm', 'unclassified'])
  })

  it('an unreadable instructions file and a bad taxonomy fail the build', async () => {
    await expect(
      buildLlmClassifyStep('0:llm-classify', { instructions: 'nope.md', send: SEND } as never, {
        baseDir: dir,
      }),
    ).rejects.toThrow('instructions file "nope.md" cannot be read')
    await writeFile(join(dir, 'bad.yml'), 'not: a list\n')
    await expect(
      buildLlmClassifyStep(
        '0:llm-classify',
        { instructions: 'classify.md', taxonomy: 'bad.yml', send: SEND } as never,
        { baseDir: dir },
      ),
    ).rejects.toThrow('taxonomy must be a list of groups')
  })
})
