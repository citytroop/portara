import type { JsonObject, JsonValue, RowEnvelope } from '@portara-io/core'

import { canonicalJson } from '@portara-io/core'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import type { TransformPipeline } from '../src/types.js'

import { compileTransforms } from '../src/compile.js'
import { buildMapStep } from '../src/steps/map.js'
import { ctx } from './helpers.js'

const here = fileURLToPath(new URL('.', import.meta.url))

/** mulberry32: tiny deterministic PRNG; the seed is fixed so the suite is reproducible. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const MERCHANTS = ['TESCO STORES 3412', 'Shell Fuel', 'tesco express', 'Unknown Vendor', 'Pret']

function envelope(ordinal: number, key: string, payload: JsonObject): RowEnvelope {
  return {
    payload,
    meta: {
      idempotencyKey: key,
      sourceId: 'bank',
      streamId: 'statement',
      runId: 'extract-run',
      batchId: `b${Math.floor(ordinal / 50)}`,
      ordinal,
      extractedAt: '2026-01-02T00:00:00.000Z',
      ...(ordinal % 7 === 0 ? { raw: { line: ordinal } } : {}),
    },
  }
}

function generate(count: number, seed: number): RowEnvelope[] {
  const rnd = mulberry32(seed)
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)] as T
  const rows: RowEnvelope[] = []
  for (let i = 0; i < count; i++) {
    const payload: JsonObject = {}
    const neg = rnd() < 0.4 ? '-' : ''
    const whole = Math.floor(rnd() * 5000)
    const grouped = whole.toLocaleString('en-US').replaceAll(',', '.')
    const cents = String(Math.floor(rnd() * 100)).padStart(2, '0')
    if (rnd() < 0.9) {
      payload['Amount'] = rnd() < 0.05 ? 'n/a' : rnd() < 0.1 ? '0,00' : `${neg}${grouped},${cents}`
    }
    if (rnd() < 0.9) {
      const d = String(1 + Math.floor(rnd() * 31)).padStart(2, '0') // 29..31 Feb-style invalid dates occur
      const m = String(1 + Math.floor(rnd() * 12)).padStart(2, '0')
      payload['Date'] = `${d}/${m}/2026`
    }
    if (rnd() < 0.85) payload['Merchant'] = pick(MERCHANTS)
    // Duplicate idempotency keys with distinct ordinals: at-least-once input is legal.
    rows.push(envelope(i, `k${Math.floor(rnd() * 300)}`, payload))
  }
  return rows
}

async function compile(transforms: JsonObject[]): Promise<TransformPipeline> {
  const res = await compileTransforms(transforms, { baseDir: here })
  if (!res.ok) throw new Error(JSON.stringify(res.errors))
  return res.pipeline
}

const id = (r: RowEnvelope): string => `${r.meta.idempotencyKey}#${r.meta.ordinal}`
const sorted = (xs: string[]): string[] => [...xs].sort()

describe('properties: six-step pipeline over 500 mixed rows', () => {
  const input = generate(500, 0x504f5254)

  it('accounts for every row, never touches meta, and every step tally balances', async () => {
    const pipeline = await compile([
      {
        map: {
          amount: { from: 'Amount', cast: 'decimal', locale: 'el', scale: 2 },
          bookedAt: { from: 'Date', cast: 'date', pattern: 'dd/MM/yyyy' },
          merchant: { from: 'Merchant', default: 'UNKNOWN' },
        },
      },
      { filter: "amount != '0.00'" },
      { derive: { isDebit: "amount|startsWith('-')", merchantUpper: 'merchant|upper' } },
      {
        lookup: {
          field: 'merchant',
          into: 'category',
          table: { 'TESCO STORES 3412': 'groceries', 'Shell Fuel': 'transport' },
          default: 'other',
        },
      },
      {
        rules: [
          { when: "merchant|lower|contains('tesco')", set: { rule: 'tesco' } },
          { when: 'true', set: { rule: 'none' } },
        ],
      },
      { script: './fixtures/tag-and-reject.mjs' },
    ])

    // Snapshot every meta BEFORE the run: output rows share meta references with the input,
    // so a post-run snapshot would hide an in-place mutation.
    const inputMeta = new Map(input.map((r) => [id(r), canonicalJson(r.meta)]))

    // Run in the production batch shape (50 rows per batch), summing tallies.
    const okRows: RowEnvelope[] = []
    const failedRows: RowEnvelope[] = []
    const dropped: RowEnvelope[] = []
    const tallies = pipeline.steps.map(() => ({ in: 0, ok: 0, failed: 0, dropped: 0 }))
    for (let i = 0; i < input.length; i += 50) {
      const batch = input.slice(i, i + 50)
      const out = await pipeline.apply(batch, ctx)
      // Replay the batch step by step to learn WHICH rows each step dropped (tallies only count them).
      let current = batch
      for (const step of pipeline.steps) {
        const res = await step.apply(current, ctx)
        const kept = new Set([...res.ok.map(id), ...res.failed.map((f) => id(f.row))])
        dropped.push(...current.filter((r) => !kept.has(id(r))))
        current = res.ok
      }
      expect(current.map(id)).toEqual(out.ok.map(id))
      okRows.push(...out.ok)
      failedRows.push(...out.failed.map((f) => f.row))
      out.tallies.forEach((t, n) => {
        const s = tallies[n]
        if (!s) return
        s.in += t.in
        s.ok += t.ok
        s.failed += t.failed
        s.dropped += t.dropped
      })
    }

    // 1. every step balances; only filter and script may drop.
    expect(pipeline.steps.map((s) => s.kind)).toEqual([
      'map',
      'filter',
      'derive',
      'lookup',
      'rules',
      'script',
    ])
    pipeline.steps.forEach((step, n) => {
      const t = tallies[n]
      expect(t, step.id).toBeDefined()
      expect(t?.in, step.id).toBe((t?.ok ?? 0) + (t?.failed ?? 0) + (t?.dropped ?? 0))
      if (step.kind !== 'filter' && step.kind !== 'script') expect(t?.dropped, step.id).toBe(0)
    })
    expect(tallies[0]?.in).toBe(500)
    for (let n = 1; n < tallies.length; n++) expect(tallies[n]?.in).toBe(tallies[n - 1]?.ok)
    // The mix must actually exercise all three outcomes, or the property proves nothing.
    expect(okRows.length).toBeGreaterThan(0)
    expect(failedRows.length).toBeGreaterThan(0)
    expect(tallies.reduce((a, t) => a + t.dropped, 0)).toBeGreaterThan(0)

    // 2. multiset of (key, ordinal) over ok + failed + dropped equals the input's.
    expect(dropped.length).toBe(tallies.reduce((a, t) => a + t.dropped, 0))
    expect(sorted([...okRows, ...failedRows, ...dropped].map(id))).toEqual(sorted(input.map(id)))
    // The generator really produced duplicate keys with distinct ordinals.
    expect(new Set(input.map((r) => r.meta.idempotencyKey)).size).toBeLessThan(input.length)

    // 3. meta of every survivor is untouched.
    for (const r of dropped) expect(canonicalJson(r.meta)).toBe(inputMeta.get(id(r)))
    for (const r of okRows) expect(canonicalJson(r.meta)).toBe(inputMeta.get(id(r)))
    for (const r of failedRows) expect(canonicalJson(r.meta)).toBe(inputMeta.get(id(r)))
  })
})

describe('properties: map algebra', () => {
  const rnd = mulberry32(42)
  const values = Array.from({ length: 200 }, (_, i): RowEnvelope => {
    const v: JsonValue =
      rnd() < 0.2 ? null : rnd() < 0.5 ? String(Math.floor(rnd() * 1e6)) : `x${i}-${rnd()}`
    return envelope(i, `k${i}`, { a: v, other: i })
  })

  it('rename round-trip restores the payloads exactly', async () => {
    const there = buildMapStep('0:map', { b: { from: 'a' } })
    const back = buildMapStep('1:map', { a: { from: 'b' } })
    const mid = await there.apply(values, ctx)
    const out = await back.apply(mid.ok, ctx)
    expect(out.failed).toEqual([])
    expect(out.ok.map((r) => r.payload)).toEqual(values.map((r) => r.payload))
    expect(out.ok.map((r) => canonicalJson(r.payload))).toEqual(
      values.map((r) => canonicalJson(r.payload)),
    )
  })

  it('casting an already-cast decimal or date column again is a no-op', async () => {
    const r2 = mulberry32(7)
    const rows = Array.from({ length: 200 }, (_, i) => {
      const cents = String(Math.floor(r2() * 100)).padStart(2, '0')
      const d = String(1 + Math.floor(r2() * 28)).padStart(2, '0')
      const m = String(1 + Math.floor(r2() * 12)).padStart(2, '0')
      return envelope(i, `k${i}`, {
        amount: `${Math.floor(r2() * 9000)},${cents}`,
        when: `${d}/${m}/2026`,
      })
    })
    // Locale decimals and pattern dates -> canonical form.
    const first = await buildMapStep('0:map', {
      amount: { cast: 'decimal', locale: 'el', scale: 2 },
      when: { cast: 'date', pattern: 'dd/MM/yyyy' },
    }).apply(rows, ctx)
    expect(first.failed).toEqual([])
    // The same cast over its own output: canonical decimals and ISO dates pass through unchanged.
    const again = buildMapStep('1:map', {
      amount: { cast: 'decimal', scale: 2 },
      when: { cast: 'date', pattern: 'dd/MM/yyyy' },
    })
    const second = await again.apply(first.ok, ctx)
    expect(second.failed).toEqual([])
    expect(second.ok).toEqual(first.ok)
    const third = await again.apply(second.ok, ctx)
    expect(third.ok).toEqual(first.ok)
  })
})
