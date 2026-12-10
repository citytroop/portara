import type { EngineContext, RowEnvelope, SourceBatch, StreamDescriptor } from '@portara-io/core'

import { collectNdjson, writeSourceToNdjson } from '@portara-io/core'
import { makeEngineContext } from '@portara-io/testkit'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createFileEngine, type FileProfile, type FileSourceEngine } from '../../src/engine.js'
import { defaultFileDeps } from '../../src/files/resolve.js'

export type Files = Record<string, string | Uint8Array>

/** A fresh temp directory holding `files`. */
export function dirWith(files: Files): string {
  const d = mkdtempSync(join(tmpdir(), 'portara-files-'))
  for (const [name, body] of Object.entries(files)) writeFileSync(join(d, name), body)
  return d
}

export interface ReadResult {
  engine: FileSourceEngine
  ctx: EngineContext
  stream: StreamDescriptor
  batches: SourceBatch[]
  rows: RowEnvelope[]
}

/** discover() and a full read() of the first stream of `profile` over the files in `d`. */
export async function readAll<C>(
  profile: FileProfile<C>,
  d: string,
  config: C,
  ctx: EngineContext = makeEngineContext({ sourceId: 'src' }),
): Promise<ReadResult> {
  const engine = createFileEngine(profile, { ...defaultFileDeps(), cwd: () => d }).create(
    config,
    ctx,
  )
  const [first] = await engine.discover()
  const stream = first as StreamDescriptor
  const batches: SourceBatch[] = []
  for await (const b of engine.read(stream)) batches.push(b)
  return { engine, ctx, stream, batches, rows: batches.flatMap((b) => b.rows) }
}

/** What a golden file pins: the schema, payload + raw + key per row, the stats, and the files in the final watermark. */
export async function goldenRun<C>(
  profile: FileProfile<C>,
  files: Files,
  config: C,
  sourceId: string,
): Promise<unknown> {
  const d = dirWith(files)
  const ctx = makeEngineContext({
    runId: '01JM25GOLDEN0000000000000',
    sourceId,
    now: () => new Date('2026-10-05T10:00:00Z'),
  })
  const engine = createFileEngine(profile, { ...defaultFileDeps(), cwd: () => d }).create(
    config,
    ctx,
  )
  const [first] = await engine.discover()
  const stream = first as StreamDescriptor
  const path = join(ctx.workDir, 'out.ndjson')
  await writeSourceToNdjson(engine, stream, ctx, path)
  const back = await collectNdjson(path)
  const stats = engine.stats()
  delete stats.rejectsPath
  return {
    schema: stream.schema,
    rows: back.rows.map((r) => ({
      payload: r.payload,
      raw: r.meta.raw,
      key: r.meta.idempotencyKey,
    })),
    stats,
    cursorFiles: (back.end?.cursor.value as { name: string }[]).map((e) => e.name),
  }
}
