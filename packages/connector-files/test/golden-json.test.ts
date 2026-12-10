import { collectNdjson, writeSourceToNdjson } from '@portara-io/core'
import { expectGolden, makeEngineContext } from '@portara-io/testkit'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { JsonCase } from './fixtures/json.js'

import { createFileEngine, jsonProfile } from '../src/engine.js'
import { defaultFileDeps } from '../src/files/resolve.js'
import { jsonCases } from './fixtures/json.js'

async function runCase(c: JsonCase) {
  const d = mkdtempSync(join(tmpdir(), 'portara-golden-json-'))
  writeFileSync(join(d, 'f.json'), c.file)
  const ctx = makeEngineContext({
    runId: '01JJSONGOLDEN000000000000',
    sourceId: 'json-golden',
    now: () => new Date('2026-09-30T10:00:00Z'),
  })
  const engine = createFileEngine(jsonProfile(), { ...defaultFileDeps(), cwd: () => d }).create(
    { path: 'f.json', ...c.config },
    ctx,
  )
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

describe('json golden', () => {
  for (const c of jsonCases) {
    it(c.name, async () => {
      if (c.error) {
        await expect(runCase(c)).rejects.toMatchObject({ name: c.error.name })
        return
      }
      await expectGolden(await runCase(c), `test/golden/json-${c.name}.json`)
    })
  }
})
