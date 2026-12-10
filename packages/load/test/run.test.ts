import {
  KEY_COLUMN,
  NO_CURSOR,
  NdjsonSink,
  type NdjsonRecord,
  type RowEnvelope,
  type WriteDisposition,
} from '@portara-io/core'
import { makeEngineContext, memoryDestination } from '@portara-io/testkit'
import { describe, expect, it } from 'vitest'

import { LoadDdlError, LoadInputError, runLoad } from '../src/index.js'

const env = (k: string, n: number | null): RowEnvelope => ({
  payload: { n },
  meta: {
    idempotencyKey: k,
    sourceId: 's',
    streamId: 't',
    runId: 'r',
    batchId: 'b',
    ordinal: 1,
    extractedAt: '2026-01-01T00:00:00Z',
  },
})
const MERGE: WriteDisposition = { mode: 'merge', keys: [KEY_COLUMN] }
const header = (): NdjsonRecord =>
  ({
    type: 'header',
    format: 'portara-ndjson',
    formatVersion: 1,
    runId: 'r',
    sourceId: 's',
    stream: { name: 't', supportsIncremental: false },
    startedAt: '2026-01-01T00:00:00Z',
  }) as NdjsonRecord
const batch = (rows: RowEnvelope[], seq = 0): NdjsonRecord => ({
  type: 'batch',
  batchId: `b${seq}`,
  seq,
  streamId: 't',
  rowCount: rows.length,
  cursor: NO_CURSOR,
})
const end = (rows: number, batches: number): NdjsonRecord => ({
  type: 'end',
  rows,
  batches,
  cursor: NO_CURSOR,
  finishedAt: '2026-01-01T00:00:01Z',
})
const stream = (rows: RowEnvelope[]): NdjsonRecord[] => [
  header(),
  ...rows.map((row): NdjsonRecord => ({ type: 'row', row })),
  batch(rows),
  end(rows.length, 1),
]
const openOf = (records: NdjsonRecord[], counter?: { n: number }) => () => {
  if (counter) counter.n += 1
  return (async function* () {
    yield* records
  })()
}

function setup() {
  const lines: string[] = []
  const sink = NdjsonSink.toWriter((l) => {
    lines.push(l)
  })
  const parsed = () => lines.map((l) => JSON.parse(l) as Record<string, unknown>)
  return { lines, sink, parsed }
}

describe('runLoad', () => {
  it('loads a clean stream: written = read, failed stream has header+end only', async () => {
    const d = memoryDestination()
    const { sink, parsed } = setup()
    const rows = [1, 2, 3].map((n) => env(`k${n}`, n))
    const summary = await runLoad({
      open: openOf(stream(rows)),
      destination: d,
      disposition: MERGE,
      ddl: 'managed',
      failed: sink,
      ctx: makeEngineContext(),
    })
    expect(summary.rows).toEqual({ read: 3, written: 3, rejected: 0 })
    expect(summary.batches).toBe(1)
    expect(summary.applied).toBe(true)
    expect(summary.aborted).toBe(false)
    expect(await d.count('t')).toBe(3)
    expect(d.finished).toBe('commit')
    expect(parsed().map((r) => r.type)).toEqual(['header', 'batch', 'end'])
  })

  it('dry-run: diff returned, nothing written, destination.executed empty, no failed sink needed', async () => {
    const d = memoryDestination()
    const summary = await runLoad({
      open: openOf(stream([env('k1', 1)])),
      destination: d,
      disposition: MERGE,
      ddl: 'managed',
      ctx: makeEngineContext(),
      dryRun: true,
    })
    expect(summary.diff.createTable).toBe(true)
    expect(summary.rows).toEqual({ read: 1, written: 0, rejected: 0 })
    expect(summary.applied).toBe(false)
    expect(summary.aborted).toBe(false)
    expect(d.executed).toEqual([])
    expect(d.tables.size).toBe(0)
    expect(d.finished).toBeUndefined()
  })

  it('ddl none with a non-empty diff throws LoadDdlError', async () => {
    const d = memoryDestination()
    const err = await runLoad({
      open: openOf(stream([env('k1', 1)])),
      destination: d,
      disposition: MERGE,
      ddl: 'none',
      ctx: makeEngineContext(),
    }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(LoadDdlError)
    expect((err as LoadDdlError).diff.createTable).toBe(true)
    expect(d.executed).toEqual([])
  })

  it('prepare runs exactly once on a zero-statement diff under ddl managed and none; applied false', async () => {
    for (const ddl of ['managed', 'none'] as const) {
      const base = memoryDestination()
      const empty = {
        createTable: false,
        addColumns: [],
        alterColumns: [],
        extraColumns: [],
        statements: [],
      }
      let prepares = 0
      const d = {
        ...base,
        diff: () => Promise.resolve(empty),
        prepare: (...a: Parameters<typeof base.prepare>) => {
          prepares += 1
          return base.prepare(...a)
        },
      }
      const summary = await runLoad({
        open: openOf(stream([env('k1', 1)])),
        destination: d,
        disposition: MERGE,
        ddl,
        ctx: makeEngineContext(),
      })
      expect(prepares, ddl).toBe(1)
      expect(summary.applied, ddl).toBe(false)
    }
  })

  it('ddl none refuses a diff carrying only a statement (e.g. an index), before prepare', async () => {
    const base = memoryDestination()
    let prepares = 0
    const d = {
      ...base,
      diff: () =>
        Promise.resolve({
          createTable: false,
          addColumns: [],
          alterColumns: [],
          extraColumns: [],
          statements: ['CREATE UNIQUE INDEX i ON t (_portara_key)'],
        }),
      prepare: (...a: Parameters<typeof base.prepare>) => {
        prepares += 1
        return base.prepare(...a)
      },
    }
    const err = await runLoad({
      open: openOf(stream([env('k1', 1)])),
      destination: d,
      disposition: MERGE,
      ddl: 'none',
      ctx: makeEngineContext(),
    }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(LoadDdlError)
    expect(prepares).toBe(0)
  })

  it('empty extract (header+end): table created, rows 0/0/0, exit path ok (Review Focus 1)', async () => {
    const d = memoryDestination()
    const { sink, parsed } = setup()
    const summary = await runLoad({
      open: openOf([header(), end(0, 0)]),
      destination: d,
      disposition: MERGE,
      ddl: 'managed',
      failed: sink,
      ctx: makeEngineContext(),
    })
    expect(summary.rows).toEqual({ read: 0, written: 0, rejected: 0 })
    expect(summary.applied).toBe(true)
    expect(d.tables.has('t')).toBe(true)
    expect(d.finished).toBe('commit')
    expect(parsed().map((r) => r.type)).toEqual(['header', 'end'])
  })

  it('poison row is isolated by bisection: 10 rows, 1 failOn → written 9, rejected 1, failure has stepId load and terminal', async () => {
    const d = memoryDestination({
      failOn: (r) => (r.meta.idempotencyKey === 'k3' ? 'boom' : undefined),
    })
    const { sink, parsed } = setup()
    const rows = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => env(`k${n}`, n))
    const summary = await runLoad({
      open: openOf(stream(rows)),
      destination: d,
      disposition: MERGE,
      ddl: 'managed',
      failed: sink,
      ctx: makeEngineContext(),
    })
    expect(summary.rows).toEqual({ read: 10, written: 9, rejected: 1 })
    expect(await d.count('t')).toBe(9)
    const failures = parsed().filter((r) => r.type === 'failed') as {
      failure: { stepId: string; errorClass: string; message: string }
    }[]
    expect(failures).toHaveLength(1)
    expect(failures[0]!.failure.stepId).toBe('load')
    expect(failures[0]!.failure.errorClass).toBe('terminal')
    expect(failures[0]!.failure.message).toBe('boom')
    const cp = parsed().find((r) => r.type === 'batch') as { failed?: number }
    expect(cp.failed).toBe(1)
  })

  it('bisects a row-scope error from a foreign core copy, recognised by code not instanceof', async () => {
    const inner = memoryDestination()
    const foreign = Object.assign(new Error('bad row'), {
      name: 'DestinationWriteError',
      code: 'destination-write',
      scope: 'row',
      errorClass: 'terminal',
    })
    const d = {
      ...inner,
      writeBatch: (s: string, rows: RowEnvelope[], disposition: WriteDisposition) =>
        rows.some((r) => r.meta.idempotencyKey === 'k3')
          ? Promise.reject(foreign)
          : inner.writeBatch(s, rows, disposition),
    }
    const { sink, parsed } = setup()
    const rows = [1, 2, 3, 4].map((n) => env(`k${n}`, n))
    const summary = await runLoad({
      open: openOf(stream(rows)),
      destination: d,
      disposition: MERGE,
      ddl: 'managed',
      failed: sink,
      ctx: makeEngineContext(),
    })
    expect(summary.rows).toEqual({ read: 4, written: 3, rejected: 1 })
    const failures = parsed().filter((r) => r.type === 'failed') as {
      failure: { stepId: string; errorClass: string; message: string }
    }[]
    expect(failures).toHaveLength(1)
    expect(failures[0]!.failure).toMatchObject({
      stepId: 'load',
      errorClass: 'terminal',
      message: 'bad row',
    })
  })

  it('records a foreign retryable row-scope error as retryable', async () => {
    const inner = memoryDestination()
    const foreign = Object.assign(new Error('fk not yet there'), {
      name: 'DestinationWriteError',
      code: 'destination-write',
      scope: 'row',
      errorClass: 'retryable',
    })
    const d = {
      ...inner,
      writeBatch: (s: string, rows: RowEnvelope[], disposition: WriteDisposition) =>
        rows.some((r) => r.meta.idempotencyKey === 'k2')
          ? Promise.reject(foreign)
          : inner.writeBatch(s, rows, disposition),
    }
    const { sink, parsed } = setup()
    const summary = await runLoad({
      open: openOf(stream([1, 2, 3].map((n) => env(`k${n}`, n)))),
      destination: d,
      disposition: MERGE,
      ddl: 'managed',
      failed: sink,
      ctx: makeEngineContext(),
    })
    expect(summary.rows).toEqual({ read: 3, written: 2, rejected: 1 })
    const failures = parsed().filter((r) => r.type === 'failed') as {
      failure: { errorClass: string; message: string }
    }[]
    expect(failures.map((f) => f.failure)).toEqual([
      expect.objectContaining({ errorClass: 'retryable', message: 'fk not yet there' }),
    ])
  })

  it('a foreign run-scope error propagates and fails the run', async () => {
    const inner = memoryDestination()
    const foreign = Object.assign(new Error('connection lost'), {
      name: 'DestinationWriteError',
      code: 'destination-write',
      scope: 'run',
      errorClass: 'terminal',
    })
    let finished: string | undefined
    const d = {
      ...inner,
      writeBatch: () => Promise.reject(foreign),
      finish: (outcome: 'commit' | 'rollback') => {
        finished = outcome
        return Promise.resolve()
      },
    }
    await expect(
      runLoad({
        open: openOf(stream([1, 2].map((n) => env(`k${n}`, n)))),
        destination: d,
        disposition: MERGE,
        ddl: 'managed',
        ctx: makeEngineContext(),
      }),
    ).rejects.toBe(foreign)
    expect(finished).toBe('rollback')
  })

  it('merge on declared keys rejects null-key rows before write (Review Focus 4)', async () => {
    const d = memoryDestination()
    const { sink, parsed } = setup()
    const summary = await runLoad({
      open: openOf(stream([env('k1', null)])),
      destination: d,
      disposition: { mode: 'merge', keys: ['n'] },
      ddl: 'managed',
      failed: sink,
      ctx: makeEngineContext(),
    })
    expect(summary.rows).toEqual({ read: 1, written: 0, rejected: 1 })
    expect(await d.count('t')).toBe(0)
    const f = parsed().find((r) => r.type === 'failed') as { failure: { message: string } }
    expect(f.failure.message).toBe('null value in merge key "n"')
  })

  it('merge on [KEY_COLUMN] writes rows whose payload has no such field', async () => {
    // Regression: the key column lives in meta, so looking for it in the payload
    // used to reject every row while the run still exited 0.
    const d = memoryDestination()
    const { sink } = setup()
    const summary = await runLoad({
      open: openOf(stream([env('k1', 1), env('k2', null)])),
      destination: d,
      disposition: MERGE,
      ddl: 'managed',
      failed: sink,
      ctx: makeEngineContext(),
    })
    expect(summary.rows).toEqual({ read: 2, written: 2, rejected: 0 })
    expect(await d.count('t')).toBe(2)
  })

  it('merge keys mixing KEY_COLUMN with a payload column are refused before anything is read', async () => {
    const d = memoryDestination()
    const counter = { n: 0 }
    const err = await runLoad({
      open: openOf(stream([env('k1', 1)]), counter),
      destination: d,
      disposition: { mode: 'merge', keys: [KEY_COLUMN, 'n'] },
      ddl: 'managed',
      ctx: makeEngineContext(),
    }).catch((e: unknown) => e)
    expect((err as Error).name).toBe('DestinationConfigError')
    expect((err as Error).message).toContain(KEY_COLUMN)
    expect((err as Error).message).toContain('n')
    expect(counter.n).toBe(0) // the input was never opened
    expect(d.executed).toEqual([])
    expect(d.tables.size).toBe(0)
  })

  it('merge keys mixing KEY_COLUMN with a payload column are refused on dry-run too', async () => {
    const d = memoryDestination()
    const err = await runLoad({
      open: openOf(stream([env('k1', 1)])),
      destination: d,
      disposition: { mode: 'merge', keys: ['n', KEY_COLUMN] },
      ddl: 'managed',
      ctx: makeEngineContext(),
      dryRun: true,
    }).catch((e: unknown) => e)
    expect((err as Error).name).toBe('DestinationConfigError')
  })

  it('maxRowErrors aborts: finish rollback, no end record in failed lines, aborted true (Review Focus 5)', async () => {
    const d = memoryDestination({
      failOn: (r) => (['k1', 'k2', 'k3'].includes(r.meta.idempotencyKey) ? 'boom' : undefined),
    })
    // pre-existing table content, committed by an earlier run
    await d.prepare('t', { type: 'object', properties: { n: { type: 'integer' } } }, MERGE)
    await d.writeBatch('t', [env('old', 0)], MERGE)
    const { sink, parsed } = setup()
    const rows = [1, 2, 3, 4, 5].map((n) => env(`k${n}`, n))
    const summary = await runLoad({
      open: openOf(stream(rows)),
      destination: d,
      disposition: { mode: 'replace' },
      ddl: 'managed',
      failed: sink,
      ctx: makeEngineContext(),
      maxRowErrors: 1,
    })
    expect(summary.aborted).toBe(true)
    expect(summary.cursor).toEqual(NO_CURSOR)
    expect(d.finished).toBe('rollback')
    expect([...d.tables.get('t')!.keys()]).toEqual(['old'])
    const types = parsed().map((r) => r.type)
    expect(types).not.toContain('end')
    expect(types).not.toContain('batch')
  })

  it('failed records in the input are refused', async () => {
    const records = [
      header(),
      {
        type: 'failed',
        failure: { row: env('k1', 1), stepId: 's', errorClass: 'terminal', message: 'x' },
      },
      end(0, 0),
    ] as NdjsonRecord[]
    await expect(
      runLoad({
        open: openOf(records),
        destination: memoryDestination(),
        disposition: MERGE,
        ddl: 'managed',
        ctx: makeEngineContext(),
      }),
    ).rejects.toThrow(LoadInputError)
  })

  it('truncated input (no end) is refused in pass 1', async () => {
    const d = memoryDestination()
    const records = stream([env('k1', 1)]).slice(0, -1)
    await expect(
      runLoad({
        open: openOf(records),
        destination: d,
        disposition: MERGE,
        ddl: 'managed',
        ctx: makeEngineContext(),
      }),
    ).rejects.toThrow(LoadInputError)
    expect(d.executed).toEqual([])
    expect(d.finished).toBeUndefined()
  })

  it('refuses a second header, a record before the header, and rows after the last batch', async () => {
    const run = (records: NdjsonRecord[]) =>
      runLoad({
        open: openOf(records),
        destination: memoryDestination(),
        disposition: MERGE,
        ddl: 'managed',
        ctx: makeEngineContext(),
      })
    await expect(run([header(), header(), end(0, 0)])).rejects.toThrow(/more than one header/)
    await expect(run([end(0, 0)])).rejects.toThrow(/before its header/)
    await expect(run([header(), { type: 'row', row: env('k1', 1) }, end(1, 0)])).rejects.toThrow(
      /after its last batch/,
    )
  })

  it('a run-scope destination error rolls back and rethrows', async () => {
    const d = memoryDestination()
    d.writeBatch = () => Promise.reject(new (class extends Error {})('disk gone'))
    await expect(
      runLoad({
        open: openOf(stream([env('k1', 1)])),
        destination: d,
        disposition: MERGE,
        ddl: 'managed',
        ctx: makeEngineContext(),
      }),
    ).rejects.toThrow('disk gone')
    expect(d.finished).toBe('rollback')
  })

  it('two passes read the same rows: open() called exactly twice', async () => {
    const counter = { n: 0 }
    const summary = await runLoad({
      open: openOf(stream([env('k1', 1), env('k2', 2)]), counter),
      destination: memoryDestination(),
      disposition: MERGE,
      ddl: 'managed',
      ctx: makeEngineContext(),
    })
    expect(counter.n).toBe(2)
    expect(summary.rows.read).toBe(2)
    expect(summary.rows.written).toBe(2)
  })

  it('a throwing finish(rollback) does not mask the original error and is called once', async () => {
    const d = memoryDestination()
    const calls: string[] = []
    d.writeBatch = () => Promise.reject(new Error('disk gone'))
    d.finish = (o) => {
      calls.push(o)
      return Promise.reject(new Error('rollback failed'))
    }
    await expect(
      runLoad({
        open: openOf(stream([env('k1', 1)])),
        destination: d,
        disposition: MERGE,
        ddl: 'managed',
        ctx: makeEngineContext(),
      }),
    ).rejects.toThrow('disk gone')
    expect(calls).toEqual(['rollback'])
  })

  it('finish(commit) throwing surfaces that error and attempts rollback once', async () => {
    const d = memoryDestination()
    const calls: string[] = []
    d.finish = (o) => {
      calls.push(o)
      return Promise.reject(new Error(`${o} failed`))
    }
    await expect(
      runLoad({
        open: openOf(stream([env('k1', 1)])),
        destination: d,
        disposition: MERGE,
        ddl: 'managed',
        ctx: makeEngineContext(),
      }),
    ).rejects.toThrow('commit failed')
    expect(calls).toEqual(['commit', 'rollback'])
  })

  it('abort path: a throwing finish(rollback) is called once and annotates the abort', async () => {
    const d = memoryDestination({ failOn: () => 'boom' })
    const calls: string[] = []
    d.finish = (o) => {
      calls.push(o)
      return Promise.reject(new Error('rollback failed'))
    }
    const summary = await runLoad({
      open: openOf(stream([env('k1', 1), env('k2', 2)])),
      destination: d,
      disposition: MERGE,
      ddl: 'managed',
      ctx: makeEngineContext(),
      maxRowErrors: 0,
    })
    // The row errors are the diagnosis; the failed rollback is reported beside them,
    // not in place of them. Still exactly one attempt: the outer catch must not retry.
    expect(summary.aborted).toBe(true)
    expect(summary.rows.rejected).toBe(2)
    expect(summary.rollbackError).toBe('rollback failed')
    expect(calls).toEqual(['rollback'])
  })

  it('multi-batch: abort on batch 2 keeps batch 1 cursor; checkpoints mirror input identity', async () => {
    const cur = (v: string) => ({ kind: 'timestamp', field: 'ts', value: v }) as never
    const b = (seq: number, rows: RowEnvelope[]): NdjsonRecord => ({
      type: 'batch',
      batchId: `in${seq}`,
      seq,
      streamId: 't',
      rowCount: rows.length,
      cursor: cur(`t${seq + 1}`),
    })
    const r1 = [env('a1', 1)]
    const r2 = [env('a2', 2), env('bad', 3)]
    const r3 = [env('a4', 4)]
    const wrap = (rows: RowEnvelope[]): NdjsonRecord[] =>
      rows.map((row): NdjsonRecord => ({ type: 'row', row }))
    const records = (withEnd: boolean): NdjsonRecord[] => [
      header(),
      ...wrap(r1),
      b(0, r1),
      ...wrap(r2),
      b(1, r2),
      ...wrap(r3),
      b(2, r3),
      ...(withEnd ? [{ ...end(4, 3), cursor: cur('t3') } as NdjsonRecord] : []),
    ]
    const failOn = (r: RowEnvelope) => (r.meta.idempotencyKey === 'bad' ? 'boom' : undefined)

    // abort on batch 2
    const a = setup()
    const sa = await runLoad({
      open: openOf(records(true)),
      destination: memoryDestination({ failOn }),
      disposition: MERGE,
      ddl: 'managed',
      failed: a.sink,
      ctx: makeEngineContext(),
      maxRowErrors: 0,
    })
    expect(sa.aborted).toBe(true)
    expect(sa.cursor).toEqual(cur('t1'))
    const ta = a.parsed()
    expect(ta.map((r) => r.type)).toEqual(['header', 'batch', 'failed'])
    expect((ta[1] as { batchId: string }).batchId).toBe('in0')

    // success path
    const s = setup()
    const ss = await runLoad({
      open: openOf(records(true)),
      destination: memoryDestination({ failOn }),
      disposition: MERGE,
      ddl: 'managed',
      failed: s.sink,
      ctx: makeEngineContext(),
    })
    expect(ss.cursor).toEqual(cur('t3'))
    const batches = s.parsed().filter((r) => r.type === 'batch') as {
      batchId: string
      seq: number
    }[]
    expect(batches.map((x) => [x.batchId, x.seq])).toEqual([
      ['in0', 0],
      ['in1', 1],
      ['in2', 2],
    ])
  })
})
