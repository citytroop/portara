import {
  collectNdjson,
  CURSOR_KINDS,
  type EngineContext,
  type SourceBatch,
  type SourceEngine,
  type SourceEngineModule,
  type StreamDescriptor,
  validateManifest,
  validateRowEnvelope,
  writeSourceToNdjson,
} from '@portara-io/core'
import { join } from 'node:path'

import { makeEngineContext } from '../context.js'

/** The subset of a test framework the contract suite needs (vitest's describe/it/expect fit). */
export interface ContractHarness {
  describe: (name: string, fn: () => void) => void
  it: (name: string, fn: () => unknown) => void
  expect: ContractExpect
}

export type ContractExpect = (
  actual: unknown,
  message?: string,
) => {
  toBe(expected: unknown): void
  toEqual(expected: unknown): void
  toBeTruthy(): void
  toBeDefined(): void
  toBeGreaterThanOrEqual(n: number): void
  toContain(item: unknown): void
}

export interface ContractSubject {
  module: SourceEngineModule<unknown>
  config: unknown
  /** Stream names discover() must include. */
  expectedStreams?: string[]
  /** Override the context (e.g. a fixed clock). */
  context?: Partial<Pick<EngineContext, 'sourceId' | 'now' | 'workDir'>>
}

interface Opened {
  engine: SourceEngine
  ctx: EngineContext
}

interface Read extends Opened {
  streams: StreamDescriptor[]
  batches: Map<string, SourceBatch[]>
}

async function open(subject: ContractSubject): Promise<Opened> {
  const ctx = makeEngineContext(subject.context ?? {})
  const engine = await subject.module.create(subject.config, ctx)
  return { engine, ctx }
}

/** Read every stream fully, then close the engine. A closed engine is never reused. */
async function readAll(subject: ContractSubject): Promise<Read> {
  const { engine, ctx } = await open(subject)
  const streams = await engine.discover()
  const batches = new Map<string, SourceBatch[]>()
  for (const stream of streams) {
    const list: SourceBatch[] = []
    for await (const b of engine.read(stream)) list.push(b)
    batches.set(stream.name, list)
  }
  await engine.close?.()
  return { engine, ctx, streams, batches }
}

const keysOf = (batches: SourceBatch[]) =>
  batches.flatMap((b) => b.rows.map((r) => r.meta.idempotencyKey))

/**
 * The shared source-engine contract. Every engine package runs this against its
 * own module (see AGENTS.md); an engine that passes can be bound by the CLI,
 * the binder, or an external orchestrator without further adaptation.
 */
export function sourceEngineContract(h: ContractHarness, subject: () => ContractSubject): void {
  const { describe, it, expect } = h

  describe('source engine contract', () => {
    it('exports a manifest that validates against connector-manifest.schema.json', () => {
      const res = validateManifest(subject().module.manifest)
      expect(res.ok, res.ok ? '' : JSON.stringify(res.errors)).toBe(true)
    })

    it('manifest kind is "source"', () => {
      expect(subject().module.manifest.kind).toBe('source')
    })

    it('discover() returns at least one stream, with unique names', async () => {
      const s = subject()
      const { streams } = await readAll(s)
      expect(streams.length).toBeGreaterThanOrEqual(1)
      expect(new Set(streams.map((x) => x.name)).size).toBe(streams.length)
      for (const name of s.expectedStreams ?? []) expect(streams.map((x) => x.name)).toContain(name)
      for (const d of streams) {
        expect(typeof d.name === 'string' && d.name.length > 0, `stream name ${d.name}`).toBe(true)
        expect(typeof d.supportsIncremental, `${d.name}.supportsIncremental`).toBe('boolean')
      }
    })

    it('every batch carries a batchId, increasing seq, its streamId and a cursor of a known kind', async () => {
      const { streams, batches } = await readAll(subject())
      for (const stream of streams) {
        let prevSeq = -1
        for (const b of batches.get(stream.name) ?? []) {
          expect(
            typeof b.batchId === 'string' && b.batchId.length > 0,
            `batchId in ${stream.name}`,
          ).toBe(true)
          expect(b.seq > prevSeq, `seq ${b.seq} after ${prevSeq} in ${stream.name}`).toBe(true)
          prevSeq = b.seq
          expect(b.streamId, `streamId of batch ${b.seq}`).toBe(stream.name)
          expect(b.cursor !== undefined && b.cursor !== null, `cursor of batch ${b.seq}`).toBe(true)
          expect(CURSOR_KINDS, `cursor.kind of batch ${b.seq}`).toContain(b.cursor?.kind)
          expect(Array.isArray(b.rows), `rows of batch ${b.seq}`).toBe(true)
        }
      }
    })

    it('every row validates against row-envelope.schema.json', async () => {
      const { streams, batches } = await readAll(subject())
      for (const stream of streams) {
        for (const b of batches.get(stream.name) ?? []) {
          for (const row of b.rows) {
            const res = validateRowEnvelope(row)
            expect(res.ok, res.ok ? '' : `${stream.name}: ${JSON.stringify(res.errors)}`).toBe(true)
          }
        }
      }
    })

    it('rows carry the context runId and sourceId, their stream id and their batch id', async () => {
      const { ctx, streams, batches } = await readAll(subject())
      for (const stream of streams) {
        for (const b of batches.get(stream.name) ?? []) {
          for (const row of b.rows) {
            expect(row.meta.runId, 'meta.runId').toBe(ctx.runId)
            expect(row.meta.sourceId, 'meta.sourceId').toBe(ctx.sourceId)
            expect(row.meta.streamId, 'meta.streamId').toBe(stream.name)
            expect(row.meta.batchId, 'meta.batchId').toBe(b.batchId)
          }
        }
      }
    })

    it('row ordinals strictly increase within a stream', async () => {
      const { streams, batches } = await readAll(subject())
      for (const stream of streams) {
        let prev = -1
        for (const b of batches.get(stream.name) ?? []) {
          for (const row of b.rows) {
            expect(row.meta.ordinal > prev, `ordinal ${row.meta.ordinal} after ${prev}`).toBe(true)
            prev = row.meta.ordinal
          }
        }
      }
    })

    it('idempotency keys are unique within a stream', async () => {
      const { streams, batches } = await readAll(subject())
      for (const stream of streams) {
        const seen = new Set<string>()
        const dupes: string[] = []
        for (const k of keysOf(batches.get(stream.name) ?? [])) {
          if (seen.has(k)) dupes.push(k)
          seen.add(k)
        }
        expect(dupes, `duplicate keys in ${stream.name}`).toEqual([])
      }
    })

    it('reading twice yields identical idempotency keys (determinism)', async () => {
      const a = await readAll(subject())
      const b = await readAll(subject())
      for (const stream of a.streams) {
        expect(keysOf(b.batches.get(stream.name) ?? []), stream.name).toEqual(
          keysOf(a.batches.get(stream.name) ?? []),
        )
      }
    })

    it('emitted cursor kinds are declared in manifest.capabilities.cursorKinds', async () => {
      const s = subject()
      const { streams, batches } = await readAll(s)
      for (const stream of streams) {
        for (const b of batches.get(stream.name) ?? []) {
          expect(
            s.module.manifest.capabilities.cursorKinds,
            `cursor kind ${b.cursor?.kind}`,
          ).toContain(b.cursor?.kind)
        }
      }
    })

    it('non-incremental streams emit cursor kind "none"', async () => {
      const { streams, batches } = await readAll(subject())
      for (const stream of streams) {
        if (stream.supportsIncremental) continue
        for (const b of batches.get(stream.name) ?? []) {
          expect(b.cursor?.kind, `${stream.name} batch ${b.seq}`).toBe('none')
        }
      }
    })

    it('incremental streams emit a real cursor on their last non-empty batch', async () => {
      const { streams, batches } = await readAll(subject())
      for (const stream of streams) {
        if (!stream.supportsIncremental) continue
        const nonEmpty = (batches.get(stream.name) ?? []).filter((b) => b.rows.length > 0)
        const last = nonEmpty[nonEmpty.length - 1]
        if (!last) continue
        expect(
          last.cursor?.kind !== 'none',
          `${stream.name} is incremental but its last batch has cursor kind "none" — it can never sync`,
        ).toBe(true)
      }
    })

    it('resuming from a batch cursor re-reads at most an overlap and never invents rows', async () => {
      const s = subject()
      const { streams, batches } = await readAll(s)
      // A fresh engine for the resume: the one above has been closed.
      const { engine } = await open(s)
      try {
        for (const stream of streams) {
          if (!stream.supportsIncremental) continue
          const all = batches.get(stream.name) ?? []
          if (all.length < 2) continue
          const first = all[0]
          if (!first) continue
          const fullKeys = new Set(keysOf(all))
          const remaining = new Set(keysOf(all.slice(1)))
          const resumed: SourceBatch[] = []
          for await (const b of engine.read(stream, first.cursor)) resumed.push(b)
          const resumedKeys = new Set(keysOf(resumed))
          for (const k of resumedKeys) {
            expect(fullKeys.has(k), `${stream.name}: unknown key after resume`).toBe(true)
          }
          for (const k of remaining) {
            expect(resumedKeys.has(k), `${stream.name}: key lost after resume`).toBe(true)
          }
        }
      } finally {
        await engine.close?.()
      }
    })

    it('writes through the NDJSON sink and reads back the same keys (--out path)', async () => {
      const s = subject()
      const { engine, ctx } = await open(s)
      try {
        const streams = await engine.discover()
        for (const stream of streams) {
          const path = join(ctx.workDir, `${stream.name}.ndjson`)
          const end = await writeSourceToNdjson(engine, stream, ctx, path)
          const back = await collectNdjson(path)
          expect(back.header?.stream.name).toBe(stream.name)
          expect(back.rows.length).toBe(end.rows)
          expect(back.batches.length).toBe(end.batches)
          expect(back.end?.cursor).toEqual(end.cursor)
          expect(back.complete).toBe(true)
          expect(back.pending).toEqual([])
          expect(back.truncated).toBe(false)
        }
      } finally {
        await engine.close?.()
      }
    })
  })
}
