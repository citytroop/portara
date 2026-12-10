import {
  type ConnectorManifest,
  contentHashKey,
  type Cursor,
  type EngineContext,
  type JsonObject,
  type SourceBatch,
  type SourceEngineModule,
  type StreamDescriptor,
} from '@portara-io/core'
import { describe, expect, it } from 'vitest'

import { type ContractHarness, fixtureEngine, sourceEngineContract } from '../src/index.js'

/**
 * A tiny in-memory test runner so the contract suite can be executed against a
 * deliberately broken engine and its failures inspected, proving the suite
 * catches contract drift rather than merely passing for the fixture.
 */
function runSuite(subject: () => { module: SourceEngineModule<unknown>; config: unknown }) {
  const cases: { name: string; fn: () => unknown }[] = []
  const prefix: string[] = []
  const harness: ContractHarness = {
    describe: (name, fn) => {
      prefix.push(name)
      fn()
      prefix.pop()
    },
    it: (name, fn) => {
      cases.push({ name: [...prefix, name].join(' > '), fn })
    },
    expect,
  }
  sourceEngineContract(harness, subject)
  return async () => {
    const failed: string[] = []
    for (const c of cases) {
      try {
        await c.fn()
      } catch {
        failed.push(c.name)
      }
    }
    return { total: cases.length, failed }
  }
}

const stream: StreamDescriptor = { name: 'tx', supportsIncremental: true, cursorField: 'n' }

function brokenModule(
  makeBatches: (ctx: EngineContext) => SourceBatch[],
  manifestPatch: Partial<ConnectorManifest> = {},
): SourceEngineModule<unknown> {
  return {
    manifest: { ...fixtureEngine.manifest, id: 'broken', ...manifestPatch },
    create: (_config, ctx) => ({
      discover: async () => [stream],
      async *read() {
        for (const b of makeBatches(ctx)) yield b
      },
    }),
  }
}

function row(
  ctx: EngineContext,
  batchId: string,
  ordinal: number,
  payload: JsonObject,
  key?: string,
) {
  return {
    payload,
    meta: {
      idempotencyKey: key ?? contentHashKey(payload, stream.name),
      sourceId: ctx.sourceId,
      streamId: stream.name,
      runId: ctx.runId,
      batchId,
      ordinal,
      extractedAt: ctx.now().toISOString(),
    },
  }
}

describe('sourceEngineContract catches contract drift', () => {
  it('passes the fixture engine in this runner too (runner sanity)', async () => {
    const run = runSuite(() => ({
      module: fixtureEngine,
      config: { streams: [{ name: 'tx', cursorField: 'n', rows: [{ n: 1 }, { n: 2 }] }] },
    }))
    const { total, failed } = await run()
    expect(total).toBeGreaterThan(5)
    expect(failed).toEqual([])
  })

  it('passes an engine that refuses read() after close() (the suite must not reuse a closed engine)', async () => {
    const strict: SourceEngineModule<unknown> = {
      manifest: { ...fixtureEngine.manifest, id: 'strict-close' },
      create: (config, ctx) => {
        const inner = fixtureEngine.create(config as never, ctx) as {
          discover(): Promise<StreamDescriptor[]>
          read(s: StreamDescriptor, c?: Cursor): AsyncIterable<SourceBatch>
        }
        let closed = false
        return {
          discover: () => inner.discover(),
          read: (s, c) => {
            if (closed) throw new Error('read() after close()')
            return inner.read(s, c)
          },
          close: async () => {
            closed = true
          },
        }
      },
    }
    const run = runSuite(() => ({
      module: strict,
      config: {
        batchSize: 1,
        streams: [{ name: 'tx', cursorField: 'n', rows: [{ n: 1 }, { n: 2 }, { n: 3 }] }],
      },
    }))
    const { failed } = await run()
    expect(failed).toEqual([])
  })

  it('fails an incremental stream that never emits a real cursor', async () => {
    const run = runSuite(() => ({
      module: brokenModule((ctx) => [
        {
          batchId: 'b0',
          seq: 0,
          streamId: 'tx',
          cursor: { kind: 'none', value: null },
          rows: [row(ctx, 'b0', 0, { n: 1 })],
        },
        {
          batchId: 'b1',
          seq: 1,
          streamId: 'tx',
          cursor: { kind: 'none', value: null },
          rows: [row(ctx, 'b1', 1, { n: 2 })],
        },
      ]),
      config: {},
    }))
    const { failed } = await run()
    expect(failed.some((n) => /cursor/i.test(n))).toBe(true)
  })

  it('fails an engine that emits duplicate idempotency keys', async () => {
    const run = runSuite(() => ({
      module: brokenModule((ctx) => [
        {
          batchId: 'b0',
          seq: 0,
          streamId: 'tx',
          cursor: { kind: 'keyset', value: 2 },
          rows: [row(ctx, 'b0', 0, { n: 1 }, 'dup'), row(ctx, 'b0', 1, { n: 2 }, 'dup')],
        },
      ]),
      config: {},
    }))
    const { failed } = await run()
    expect(failed.some((n) => /idempotency|unique/i.test(n))).toBe(true)
  })

  it('fails an engine that emits a batch without a cursor', async () => {
    const run = runSuite(() => ({
      module: brokenModule((ctx) => [
        {
          batchId: 'b0',
          seq: 0,
          streamId: 'tx',
          cursor: undefined as unknown as Cursor,
          rows: [row(ctx, 'b0', 0, { n: 1 })],
        },
      ]),
      config: {},
    }))
    const { failed } = await run()
    expect(failed.some((n) => /cursor/i.test(n))).toBe(true)
  })

  it('fails an engine whose manifest is invalid', async () => {
    const run = runSuite(() => ({
      module: brokenModule(() => [], { manifestVersion: 2 as unknown as 1 }),
      config: {},
    }))
    const { failed } = await run()
    expect(failed.some((n) => /manifest/i.test(n))).toBe(true)
  })

  it('fails an engine whose rows carry the wrong runId', async () => {
    const run = runSuite(() => ({
      module: brokenModule((ctx) => [
        {
          batchId: 'b0',
          seq: 0,
          streamId: 'tx',
          cursor: { kind: 'keyset', value: 1 },
          rows: [
            {
              ...row(ctx, 'b0', 0, { n: 1 }),
              meta: { ...row(ctx, 'b0', 0, { n: 1 }).meta, runId: 'other' },
            },
          ],
        },
      ]),
      config: {},
    }))
    const { failed } = await run()
    expect(failed.some((n) => /runId|context/i.test(n))).toBe(true)
  })
})
