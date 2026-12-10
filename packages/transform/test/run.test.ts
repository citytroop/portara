import type { RowEnvelope } from '@portara-io/core'

import { collectNdjson, NdjsonSink, readNdjson } from '@portara-io/core'
import { FixtureProvider } from '@portara-io/llm'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'

import { compileTransforms } from '../src/compile.js'
import { runTransform, TransformInputError } from '../src/run.js'
import { makeCtx } from './helpers.js'

const fixedNow = () => new Date('2026-01-01T00:00:00Z')

function envelope(n: number, amount: string): RowEnvelope {
  return {
    payload: { amount },
    meta: {
      idempotencyKey: `k${n}`,
      sourceId: 'src',
      streamId: 'main',
      runId: 'extract-run',
      batchId: n < 2 ? 'b0' : 'b1',
      ordinal: n,
      extractedAt: '2026-01-01T00:00:00.000Z',
    },
  }
}

const stream = { name: 'main', supportsIncremental: true }
const cur = (value: string) => ({ kind: 'file-watermark' as const, value })

async function writeInput(
  path: string,
  opts: { end?: boolean; failedLine?: boolean; amounts?: string[] } = {},
): Promise<void> {
  const a = opts.amounts ?? ['1.50', 'twelve', '0.00', '7.25']
  const sink = await NdjsonSink.open(path, { now: fixedNow })
  await sink.header({ runId: 'extract-run', sourceId: 'src', stream })
  await sink.row(envelope(0, a[0] ?? ''))
  await sink.row(envelope(1, a[1] ?? ''))
  if (opts.failedLine) {
    await sink.failure({
      row: envelope(9, 'x'),
      stepId: 'extract',
      errorClass: 'terminal',
      message: 'bad',
    })
  }
  await sink.checkpoint({ batchId: 'b0', seq: 0, streamId: 'main', cursor: cur('a') })
  await sink.row(envelope(2, a[2] ?? ''))
  await sink.row(envelope(3, a[3] ?? ''))
  await sink.checkpoint({ batchId: 'b1', seq: 1, streamId: 'main', cursor: cur('b') })
  if (opts.end === false) await sink.close()
  else await sink.end({ finishedAt: '2026-01-01T00:05:00.000Z' })
}

describe('runTransform', () => {
  let dir: string
  let inputPath: string
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'run-'))
    inputPath = join(dir, 'in.ndjson')
    await writeInput(inputPath)
  })

  const compile = async () => {
    const res = await compileTransforms(
      [{ map: { amount: { cast: 'decimal' } } }, { filter: "amount != '0.00'" }],
      { baseDir: '.' },
    )
    if (!res.ok) throw new Error(JSON.stringify(res.errors))
    return res.pipeline
  }

  const runFile = async (path: string, maxRowErrors?: number) => {
    const outLines: string[] = []
    const failedLines: string[] = []
    const summary = await runTransform({
      records: readNdjson(path),
      out: NdjsonSink.toWriter((l) => {
        outLines.push(l)
      }),
      failed: NdjsonSink.toWriter((l) => {
        failedLines.push(l)
      }),
      pipeline: await compile(),
      ctx: makeCtx(), // fresh ctx each run: its clock/runId must not leak into the bytes
      ...(maxRowErrors === undefined ? {} : { maxRowErrors }),
    })
    return { summary, out: outLines.join(''), failed: failedLines.join('') }
  }
  const runOnce = (maxRowErrors?: number) => runFile(inputPath, maxRowErrors)

  it('is a pure function of the input: identical bytes on a second run', async () => {
    const a = await runOnce()
    const b = await runOnce()
    expect(b.out).toBe(a.out)
    expect(b.failed).toBe(a.failed)
  })

  it('preserves framing: input identity, batch ids, cursors, end cursor and times', async () => {
    const { out } = await runOnce()
    const input = await collectNdjson(inputPath)
    const outPath = join(dir, 'out.ndjson')
    await writeFile(outPath, out)
    const clean = await collectNdjson(outPath)
    expect(clean.header).toMatchObject({
      runId: input.header?.runId,
      sourceId: input.header?.sourceId,
      startedAt: input.header?.startedAt,
    })
    expect(clean.batches.map((b) => [b.batchId, b.seq, b.cursor])).toEqual(
      input.batches.map((b) => [b.batchId, b.seq, b.cursor]),
    )
    expect(clean.end?.cursor).toEqual(input.end?.cursor)
    expect(clean.end?.finishedAt).toBe(input.end?.finishedAt)
    expect(clean.rows.map((r) => r.payload['amount'])).toEqual(['1.50', '7.25'])
  })

  it('a poison row lands in failed with its envelope intact; accounting is exact', async () => {
    const { summary, failed } = await runOnce()
    expect(summary.rows).toEqual({ read: 4, ok: 2, failed: 1, dropped: 1 })
    expect(summary.rows.read).toBe(summary.rows.ok + summary.rows.failed + summary.rows.dropped)
    expect(summary.batches).toBe(2)
    expect(summary.steps.map((s) => [s.id, s.in, s.ok, s.failed, s.dropped])).toEqual([
      ['0:map', 4, 3, 1, 0],
      ['1:filter', 3, 2, 0, 1],
    ])
    const failedPath = join(dir, 'failed.ndjson')
    await writeFile(failedPath, failed)
    const f = await collectNdjson(failedPath)
    expect(f.failures[0]?.row.payload['amount']).toBe('twelve')
    expect(f.failures[0]?.stepId).toBe('0:map')
    expect(f.end?.failed).toBe(1)
  })

  it('maxRowErrors aborts without end records', async () => {
    const { summary, out, failed } = await runOnce(0)
    expect(summary.aborted).toBe(true)
    expect(out).not.toContain('"type":"end"')
    expect(failed).not.toContain('"type":"end"')
    expect(out).not.toContain('"type":"batch"')
  })

  it('abort in the second batch keeps batch 1 durable and surfaces the failures as pending', async () => {
    const p = join(dir, 'abort2.ndjson')
    await writeInput(p, { amounts: ['1.50', '2.00', 'bad', '7.25'] })
    const { summary, out, failed } = await runFile(p, 0)
    expect(summary.aborted).toBe(true)
    expect(summary.cursor).toEqual(cur('a'))
    expect(summary.rows.failed).toBe(1)
    expect(out).not.toContain('"type":"end"')
    expect(failed).not.toContain('"type":"end"')
    const op = join(dir, 'abort2-out.ndjson')
    const fp = join(dir, 'abort2-failed.ndjson')
    await writeFile(op, out)
    await writeFile(fp, failed)
    const c = await collectNdjson(op, { tolerateTruncation: true })
    const f = await collectNdjson(fp, { tolerateTruncation: true })
    expect(c.batches).toHaveLength(1)
    expect(c.rows).toHaveLength(2)
    expect(c.pending).toHaveLength(0)
    expect(f.batches).toHaveLength(1)
    expect(f.failures).toHaveLength(0)
    expect(f.pendingFailures).toHaveLength(1)
    expect(f.pendingFailures[0]?.row.payload['amount']).toBe('bad')
  })

  it('maxRowErrors counts cumulatively across batches', async () => {
    const p = join(dir, 'cumulative.ndjson')
    await writeInput(p, { amounts: ['bad', '2.00', 'bad', '7.25'] })
    const { summary } = await runFile(p, 1)
    expect(summary.aborted).toBe(true)
    expect(summary.rows.failed).toBe(2)
    expect(summary.cursor).toEqual(cur('a'))
    const ok = await runFile(p, 2)
    expect(ok.summary.aborted).toBe(false)
  })

  it('a failure count at the limit does not abort', async () => {
    const { summary } = await runOnce(1)
    expect(summary.aborted).toBe(false)
  })

  it('rejects a truncated input (sink closed without end)', async () => {
    const p = join(dir, 'trunc.ndjson')
    await writeInput(p, { end: false })
    await expect(runFile(p)).rejects.toThrow(TransformInputError)
  })

  it('rejects an input that already contains failed records', async () => {
    const p = join(dir, 'withfailed.ndjson')
    await writeInput(p, { failedLine: true })
    await expect(runFile(p)).rejects.toThrow(TransformInputError)
    // and a previous run's failed output fed back in
    const { failed } = await runOnce()
    const fp = join(dir, 'fed-back.ndjson')
    await writeFile(fp, failed)
    await expect(runFile(fp)).rejects.toThrow(TransformInputError)
  })

  it('rejects rows left in the buffer when end arrives', async () => {
    const p = join(dir, 'dangling.ndjson')
    const sink = await NdjsonSink.open(p, { now: fixedNow })
    await sink.header({ runId: 'extract-run', sourceId: 'src', stream })
    await sink.row(envelope(0, '1'))
    await sink.end()
    await expect(runFile(p)).rejects.toThrow(TransformInputError)
  })

  it('rejects records before a header', async () => {
    const p = join(dir, 'nohdr.ndjson')
    const sink = await NdjsonSink.open(p, { now: fixedNow })
    await sink.row(envelope(0, '1'))
    await sink.close()
    await expect(runFile(p)).rejects.toThrow()
  })

  it('an empty transforms list is the identity pipeline', async () => {
    const res = await compileTransforms([], { baseDir: '.' })
    expect(res.ok).toBe(true)
  })
})

describe('runTransform with llm-classify', () => {
  const ANSWER = {
    categoryGroup: 'Expenses',
    category: 'Travel',
    categoryDetail: null,
    confidence: 0.9,
    note: 'ok',
    flags: [],
  }

  async function setup(amounts: string[]) {
    const base = await mkdtemp(join(tmpdir(), 'run-llm-base-'))
    const work = await mkdtemp(join(tmpdir(), 'run-llm-work-'))
    await writeFile(join(base, 'classify.md'), 'Classify.\n')
    const input = join(base, 'in.ndjson')
    await writeInput(input, { amounts })
    const provider = new FixtureProvider(
      amounts.map((amount) => ({ match: { amount }, answer: ANSWER })),
    )
    const compiled = await compileTransforms(
      [
        { map: { amount: { cast: 'decimal' } } },
        { 'llm-classify': { instructions: 'classify.md', send: ['amount'] } },
      ],
      { baseDir: base, llm: { provider } },
    )
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.errors))
    const run = (maxRowErrors?: number) =>
      runTransform({
        records: readNdjson(input),
        out: NdjsonSink.toWriter(() => undefined),
        failed: NdjsonSink.toWriter(() => undefined),
        pipeline: compiled.pipeline,
        ctx: { ...makeCtx(), workDir: work },
        ...(maxRowErrors === undefined ? {} : { maxRowErrors }),
      })
    return { base, run }
  }

  it('summary.llm sums the classify step and finish() runs after a normal end', async () => {
    const { base, run } = await setup(['1.50', '2.50', '3.50', '4.50'])
    const summary = await run()
    expect(summary.aborted).toBe(false)
    expect(summary.llm).toMatchObject({ calls: 2, failedCalls: 0, sent: 4, cacheHits: 0 })
    expect(summary.llm?.discovered).toEqual(['Expenses', 'Expenses > Travel'])
    const text = await readFile(join(base, 'categories.discovered.yml'), 'utf8')
    expect(text).toContain('Travel')
  })

  it('finish() does not run after an abort, and summary.llm still reports the paid calls', async () => {
    const { base, run } = await setup(['bad', '2.50', '3.50', '4.50'])
    const summary = await run(0)
    expect(summary.aborted).toBe(true)
    expect(summary.llm).toMatchObject({ calls: 1, failedCalls: 0, sent: 1, cacheHits: 0 })
    await expect(readFile(join(base, 'categories.discovered.yml'), 'utf8')).rejects.toThrow()
  })

  it('summary.llm is absent when no step reports', async () => {
    const compiled = await compileTransforms([{ filter: 'true' }], { baseDir: '.' })
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.errors))
    const dir = await mkdtemp(join(tmpdir(), 'run-nollm-'))
    const input = join(dir, 'in.ndjson')
    await writeInput(input)
    const summary = await runTransform({
      records: readNdjson(input),
      out: NdjsonSink.toWriter(() => undefined),
      failed: NdjsonSink.toWriter(() => undefined),
      pipeline: compiled.pipeline,
      ctx: makeCtx(),
    })
    expect(summary).not.toHaveProperty('llm')
  })

  it('sums the figures of several steps and concatenates their discovered lists', async () => {
    const { base, work, input, provider } = await twoStepSetup()
    const compiled = await compileTransforms(
      [
        { 'llm-classify': { instructions: 'classify.md', send: ['amount'] } },
        {
          'llm-classify': {
            instructions: 'classify.md',
            taxonomy: 'categories.yml',
            send: ['amount'],
            when: 'true',
          },
        },
      ],
      { baseDir: base, llm: { provider } },
    )
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.errors))
    const summary = await runTransform({
      records: readNdjson(input),
      out: NdjsonSink.toWriter(() => undefined),
      failed: NdjsonSink.toWriter(() => undefined),
      pipeline: compiled.pipeline,
      ctx: { ...makeCtx(), workDir: work },
    })
    expect(summary.llm).toMatchObject({ calls: 4, sent: 8 })
    expect(summary.llm?.discovered).toEqual(['Expenses', 'Expenses > Travel'])
  })
})

async function twoStepSetup() {
  const base = await mkdtemp(join(tmpdir(), 'run-llm-two-'))
  const work = await mkdtemp(join(tmpdir(), 'run-llm-two-work-'))
  await writeFile(join(base, 'classify.md'), 'Classify.\n')
  await writeFile(join(base, 'categories.yml'), '- Expenses:\n    - Travel\n')
  const input = join(base, 'in.ndjson')
  const amounts = ['1.50', '2.50', '3.50', '4.50']
  await writeInput(input, { amounts })
  const answer = {
    categoryGroup: 'Expenses',
    category: 'Travel',
    categoryDetail: null,
    confidence: 0.9,
    note: 'ok',
    flags: [],
  }
  const provider = new FixtureProvider(amounts.map((amount) => ({ match: { amount }, answer })))
  return { base, work, input, provider }
}
