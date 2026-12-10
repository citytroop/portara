import { collectNdjson, writeSourceToNdjson } from '@portara-io/core'
import { expectGolden, makeEngineContext } from '@portara-io/testkit'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { createFileEngine, csvProfile } from '../src/engine.js'
import { defaultFileDeps } from '../src/files/resolve.js'
import { csvCases } from './fixtures/csv.js'

describe('csv golden', () => {
  for (const c of csvCases) {
    it(c.name, async () => {
      const d = mkdtempSync(join(tmpdir(), 'portara-golden-'))
      writeFileSync(join(d, 'f.csv'), c.file)
      const ctx = makeEngineContext({
        runId: '01JCSVGOLDEN0000000000000',
        sourceId: 'csv-golden',
        now: () => new Date('2026-09-30T10:00:00Z'),
      })
      const engine = createFileEngine(csvProfile(), { ...defaultFileDeps(), cwd: () => d }).create(
        { path: 'f.csv', ...c.config },
        ctx,
      )
      const run = async () => {
        const [stream] = await engine.discover()
        const path = join(ctx.workDir, 'out.ndjson')
        await writeSourceToNdjson(engine, stream!, ctx, path)
        const back = await collectNdjson(path)
        const stats = engine.stats()
        delete stats.rejectsPath
        return {
          schema: stream!.schema,
          rows: back.rows.map((r) => ({
            payload: r.payload,
            raw: r.meta.raw,
            key: r.meta.idempotencyKey,
          })),
          stats,
          cursorFiles: (back.end?.cursor.value as { name: string }[]).map((e) => e.name),
        }
      }
      if (c.error) {
        await expect(run()).rejects.toMatchObject({
          name: c.error.name,
          ...(c.error.row === undefined ? {} : { row: c.error.row }),
        })
        return
      }
      await expectGolden(await run(), `test/golden/csv-${c.name}.json`)
    })
  }
})
