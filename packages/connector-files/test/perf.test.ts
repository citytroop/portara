import { makeEngineContext } from '@portara-io/testkit'
import { createWriteStream, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { csvEngine } from '../src/engine.js'

const ROWS = 1_000_000
/** Natural keys stream with a flat footprint; content-hash keys hold one hash per distinct row per file (~150 MB per million). */
const CEILINGS_MB = { natural: 200, 'content-hash': 400 }

describe.skipIf(process.env['PORTARA_PERF'] !== '1')('perf', () => {
  const d = mkdtempSync(join(tmpdir(), 'portara-perf-'))
  const path = join(d, 'big.csv')
  const written = new Promise<void>((resolve, reject) => {
    const w = createWriteStream(path)
    w.on('error', reject)
    w.write('id,amount,when,note\n')
    let i = 0
    const pump = (): void => {
      let ok = true
      while (i < ROWS && ok) {
        const day = String((i % 28) + 1).padStart(2, '0')
        ok = w.write(`${i},${(i % 1000) / 100},2025-01-${day},row ${i}\n`)
        i++
      }
      if (i < ROWS) w.once('drain', pump)
      else w.end(resolve)
    }
    pump()
  })
  for (const [mode, ceiling] of Object.entries(CEILINGS_MB)) {
    it(`streams ${ROWS} CSV rows with ${mode} keys under ${ceiling} MB of resident growth`, async () => {
      await written
      globalThis.gc?.()
      const before = process.memoryUsage().rss
      let peak = before
      const engine = csvEngine.create(
        {
          path,
          fields: { id: { type: 'integer' }, amount: { type: 'decimal' }, when: { type: 'date' } },
          schema: { mode: 'declared' },
          ...(mode === 'natural' ? { key: { fields: ['id'] } } : {}),
          retainRaw: false,
        },
        makeEngineContext(),
      )
      const [stream] = await engine.discover()
      let rows = 0
      for await (const b of engine.read(stream!)) {
        rows += b.rows.length
        if (rows % 100_000 < b.rows.length) peak = Math.max(peak, process.memoryUsage().rss)
      }
      expect(rows).toBe(ROWS)
      expect((peak - before) / 1_048_576).toBeLessThan(ceiling)
    }, 300_000)
  }
})
