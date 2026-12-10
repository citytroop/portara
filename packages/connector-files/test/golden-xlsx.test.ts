import { collectNdjson, writeSourceToNdjson } from '@portara-io/core'
import { buildXlsx, expectGolden, makeEngineContext } from '@portara-io/testkit'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { XlsxCase } from './fixtures/xlsx.js'

import { createFileEngine, xlsxProfile } from '../src/engine.js'
import { defaultFileDeps } from '../src/files/resolve.js'
import { xlsxCases } from './fixtures/xlsx.js'

async function runCase(c: XlsxCase) {
  const d = mkdtempSync(join(tmpdir(), 'portara-golden-xlsx-'))
  writeFileSync(join(d, 'f.xlsx'), buildXlsx(c.workbook))
  const ctx = makeEngineContext({
    runId: '01JXLSXGOLDEN000000000000',
    sourceId: 'xlsx-golden',
    now: () => new Date('2026-09-30T10:00:00Z'),
  })
  const engine = createFileEngine(xlsxProfile(), { ...defaultFileDeps(), cwd: () => d }).create(
    { path: 'f.xlsx', ...c.config },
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

describe('xlsx golden', () => {
  for (const c of xlsxCases.filter((x) => x.error === undefined)) {
    it(c.name, async () => {
      await expectGolden(await runCase(c), `test/golden/xlsx-${c.name}.json`)
    })
  }
  it('xlsx: value under an empty header is a parse error', async () => {
    const c = xlsxCases.find((x) => x.name === 'xlsx-stray-value')!
    await expect(runCase(c)).rejects.toMatchObject({ name: 'FileParseError', row: 2, column: '2' })
  })
})
