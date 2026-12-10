import type { JsonObject, RowEnvelope } from '@portara-io/core'

import { collectNdjson, NdjsonSink, readNdjson } from '@portara-io/core'
import { FixtureProvider } from '@portara-io/llm'
import { expectGolden } from '@portara-io/testkit'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'vitest'

import type { CompileOptions } from '../src/types.js'

import { compileTransforms } from '../src/compile.js'
import { runTransform } from '../src/run.js'
import { makeCtx } from './helpers.js'

const fixedNow = () => new Date('2026-01-01T00:00:00Z')
const here = fileURLToPath(new URL('.', import.meta.url))
const stream = { name: 'statement', supportsIncremental: true }

/** One shared 8-row builder: locale decimals, pattern dates, a missing field, an awkward column, one poison row. */
const PAYLOADS: JsonObject[] = [
  {
    Date: '05/01/2026',
    Amount: '1.234,50',
    'Amount GBP': '1,100.00',
    Merchant: 'TESCO STORES 3412',
  },
  { Date: '06/01/2026', Amount: '-45,90', 'Amount GBP': '-40.10', Merchant: 'Shell Fuel' },
  { Date: '07/01/2026', Amount: '0,00', 'Amount GBP': '0.00', Merchant: 'Refund Pending' },
  { Date: '08/01/2026', Amount: '12,00', 'Amount GBP': '10.50' },
  { Date: '09/01/2026', Amount: '-3,20', 'Amount GBP': '-2.80', Merchant: 'tesco express' },
  { Date: '10/01/2026', Amount: '2.000,00', 'Amount GBP': '1,750.00', Merchant: 'Unknown Vendor' },
  { Date: '31/02/2026', Amount: 'n/a', 'Amount GBP': 'n/a', Merchant: 'Poison Row' },
  { Date: '12/01/2026', Amount: '-3,20', 'Amount GBP': '-2.80', Merchant: 'tesco express' },
]

function envelope(i: number, payload: JsonObject): RowEnvelope {
  return {
    payload,
    meta: {
      idempotencyKey: `golden-${i}`,
      sourceId: 'bank',
      streamId: 'statement',
      runId: 'extract-run',
      batchId: i < 4 ? 'b0' : 'b1',
      ordinal: i,
      extractedAt: '2026-01-02T00:00:00.000Z',
    },
  }
}

async function runGolden(
  name: string,
  transforms: JsonObject[],
  options: Partial<CompileOptions> = {},
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'golden-'))
  const input = join(dir, 'in.ndjson')
  const sink = await NdjsonSink.open(input, { now: fixedNow })
  await sink.header({ runId: 'extract-run', sourceId: 'bank', stream })
  for (const [i, p] of PAYLOADS.entries()) {
    await sink.row(envelope(i, p))
    if (i === 3 || i === 7) {
      await sink.checkpoint({
        batchId: i === 3 ? 'b0' : 'b1',
        seq: i === 3 ? 0 : 1,
        streamId: 'statement',
        cursor: { kind: 'file-watermark', value: i === 3 ? 'w1' : 'w2' },
      })
    }
  }
  await sink.end({ finishedAt: '2026-01-02T00:01:00.000Z' })

  const compiled = await compileTransforms(transforms, { baseDir: here, ...options })
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.errors))
  const outPath = join(dir, 'out.ndjson')
  const failedPath = join(dir, 'failed.ndjson')
  const out = await NdjsonSink.open(outPath)
  const failed = await NdjsonSink.open(failedPath)
  await runTransform({
    records: readNdjson(input),
    out,
    failed,
    pipeline: compiled.pipeline,
    ctx: { ...makeCtx(), workDir: dir },
  })
  const clean = await collectNdjson(outPath)
  const rejected = await collectNdjson(failedPath)
  await expectGolden(
    {
      rows: clean.rows,
      failures: rejected.failures,
      batches: clean.batches,
      failedBatches: rejected.batches,
      end: clean.end,
      failedEnd: rejected.end,
    },
    join(here, 'golden', `${name}.json`),
  )
}

const MAP: JsonObject = {
  amount: { from: 'Amount', cast: 'decimal', locale: 'el', scale: 2 },
  bookedAt: { from: 'Date', cast: 'date', pattern: 'dd/MM/yyyy' },
  amountGbp: { from: 'Amount GBP', cast: 'decimal', scale: 2, groupSeparator: ',' },
  merchant: { from: 'Merchant', default: 'UNKNOWN' },
}
const FILTER = "amount != '0.00'"
const DERIVE: JsonObject = { isDebit: "amount|startsWith('-')", merchantUpper: 'merchant|upper' }
const TABLE = { 'TESCO STORES 3412': 'groceries', 'Shell Fuel': 'transport' }
const RULES = (field: string): JsonObject[] => [
  { when: `${field}|lower|contains('tesco')`, set: { category: 'groceries' } },
  { when: `${field}|lower|contains('shell')`, set: { category: 'transport' } },
]
const SCRIPT = './fixtures/tag-and-reject.mjs'

describe('per-step goldens', () => {
  it('map', () => runGolden('step-map', [{ map: MAP }]))
  it('filter', () => runGolden('step-filter', [{ filter: "Amount != '0,00'" }]))
  it('derive', () =>
    runGolden('step-derive', [
      { derive: { isDebit: "Amount|startsWith('-')", merchantUpper: 'Merchant|upper' } },
    ]))
  it('lookup', () =>
    runGolden('step-lookup', [
      { lookup: { field: 'Merchant', into: 'category', table: TABLE, onMiss: 'fail' } },
    ]))
  it('rules', () => runGolden('step-rules', [{ rules: RULES('Merchant') }]))
  it('script', () => runGolden('step-script', [{ script: SCRIPT }]))
})

describe('llm-classify', () => {
  const answer = (category: string) => ({
    categoryGroup: 'Expenses',
    category,
    categoryDetail: null,
    confidence: 0.92,
    note: 'recorded answer',
    flags: [],
  })
  // Every merchant the rules step leaves alone is answered except 'Poison Row'.
  const provider = new FixtureProvider([
    { match: { Merchant: 'Refund Pending' }, answer: answer('Other') },
    { match: { Merchant: 'Unknown Vendor' }, answer: answer('Other') },
  ])
  it('step-llm-classify', () =>
    runGolden(
      'step-llm-classify',
      [
        { rules: RULES('Merchant') },
        {
          'llm-classify': {
            instructions: 'fixtures/classify-instructions.md',
            taxonomy: 'fixtures/categories.yml',
            send: ['Merchant'],
          },
        },
      ],
      { llm: { provider } },
    ))
})

describe('combined', () => {
  it('banking-six-steps', () =>
    runGolden('banking-six-steps', [
      { map: MAP },
      { filter: FILTER },
      { derive: DERIVE },
      { lookup: { field: 'merchant', into: 'category', table: TABLE, default: 'other' } },
      { rules: RULES('merchant') },
      { script: SCRIPT },
    ]))
})
