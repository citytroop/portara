import type { NdjsonRecord, RowEnvelope } from '@portara-io/core'

import { NdjsonSink, readNdjson } from '@portara-io/core'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

import { compileTransforms } from '../src/compile.js'
import { runTransform } from '../src/run.js'
import { makeCtx } from './helpers.js'

const ROWS = 1_000_000
const BATCH = 5_000
const SAMPLE_EVERY = 50 // batches
const CEILING_MIB = 256
const CATEGORIES = ['groceries', 'transport', 'dining', 'other']

const fixedNow = () => new Date('2026-01-01T00:00:00Z')
const mib = (bytes: number): number => bytes / 1_048_576

function envelope(i: number): RowEnvelope {
  const cents = String(i % 100).padStart(2, '0')
  return {
    payload: {
      id: i,
      amount: `${Math.floor((i % 5000) / 100)},${cents}`, // el locale; '0,00' every 5000th row
      category: CATEGORIES[i % CATEGORIES.length] as string,
      note: `row ${i}`,
      when: '15/01/2026',
    },
    meta: {
      idempotencyKey: `k${i}`,
      sourceId: 'bank',
      streamId: 'statement',
      runId: 'extract-run',
      batchId: `b${Math.floor(i / BATCH)}`,
      ordinal: i,
      extractedAt: '2026-01-02T00:00:00.000Z',
    },
  }
}

// Opt-in like connector-files' perf test: 1M rows cost minutes. Run with PORTARA_PERF=1.
describe.skipIf(process.env['PORTARA_PERF'] !== '1')('scale', () => {
  let dir: string | undefined
  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true })
  })

  it(
    `transforms ${ROWS} rows into file sinks within ${CEILING_MIB} MiB of heap growth`,
    {
      timeout: 180_000,
    },
    async () => {
      dir = await mkdtemp(join(tmpdir(), 'portara-scale-'))
      const inPath = join(dir, 'in.ndjson')
      const outPath = join(dir, 'out.ndjson')
      const failedPath = join(dir, 'failed.ndjson')
      const t0 = Date.now()

      const sink = await NdjsonSink.open(inPath, { now: fixedNow })
      await sink.header({
        runId: 'extract-run',
        sourceId: 'bank',
        stream: { name: 'statement', supportsIncremental: true },
      })
      for (let b = 0; b * BATCH < ROWS; b++) {
        for (let i = b * BATCH; i < (b + 1) * BATCH; i++) await sink.row(envelope(i))
        await sink.checkpoint({
          batchId: `b${b}`,
          seq: b,
          streamId: 'statement',
          cursor: { kind: 'file-watermark', value: `w${b}` },
        })
      }
      await sink.end({ finishedAt: '2026-01-02T00:01:00.000Z' })
      const generated = Date.now() - t0

      const compiled = await compileTransforms(
        [
          {
            map: {
              amount: { cast: 'decimal', locale: 'el', scale: 2 },
              when: { cast: 'date', pattern: 'dd/MM/yyyy' },
            },
          },
          { filter: "amount != '0.00'" },
          {
            rules: [
              { when: "category == 'groceries'", set: { tier: 'essential' } },
              { when: "category == 'transport'", set: { tier: 'essential' } },
              { when: 'true', set: { tier: 'discretionary' } },
            ],
          },
        ],
        { baseDir: dir },
      )
      if (!compiled.ok) throw new Error(JSON.stringify(compiled.errors))

      globalThis.gc?.()
      const baseline = process.memoryUsage().heapUsed
      let peak = baseline
      let batches = 0
      async function* sampled(): AsyncGenerator<NdjsonRecord> {
        for await (const rec of readNdjson(inPath)) {
          if (rec.type === 'batch' && ++batches % SAMPLE_EVERY === 0) {
            peak = Math.max(peak, process.memoryUsage().heapUsed)
          }
          yield rec
        }
      }

      const out = await NdjsonSink.open(outPath)
      const failed = await NdjsonSink.open(failedPath)
      const t1 = Date.now()
      const summary = await runTransform({
        records: sampled(),
        out,
        failed,
        pipeline: compiled.pipeline,
        ctx: makeCtx(),
      })
      const transformed = Date.now() - t1

      // Rows with '0,00' (i % 5000 === 0) are filtered; nothing fails.
      const expected = ROWS - ROWS / 5000
      expect(summary.aborted).toBe(false)
      expect(summary.rows).toEqual({ read: ROWS, ok: expected, failed: 0, dropped: ROWS / 5000 })
      expect(summary.batches).toBe(ROWS / BATCH)
      // Stream the output back (never collect 1M rows): count row records and read the end record.
      let counted = 0
      let endRows: number | undefined
      for await (const rec of readNdjson(outPath)) {
        if (rec.type === 'row') counted++
        else if (rec.type === 'end') endRows = rec.rows
      }
      expect(counted).toBe(expected)
      expect(endRows).toBe(expected)

      const growth = mib(peak - baseline)
      console.info(
        `scale: generate ${generated} ms, transform ${transformed} ms, peak heap growth ${growth.toFixed(1)} MiB`,
      )
      expect(growth).toBeLessThan(CEILING_MIB)
    },
  )
})
