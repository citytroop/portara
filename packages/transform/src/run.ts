import type {
  Cursor,
  EngineContext,
  HeaderRecord,
  NdjsonRecord,
  NdjsonSink,
  RowEnvelope,
} from '@portara-io/core'
import type { LlmRunReport } from '@portara-io/llm'

import { NO_CURSOR } from '@portara-io/core'

import type { StepTally, TransformPipeline } from './types.js'

/** The input stream is not a complete extract (no end, or rows after the last batch). */
export class TransformInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TransformInputError'
  }
}

export interface RunTransformOptions {
  records: AsyncIterable<NdjsonRecord>
  out: NdjsonSink
  failed: NdjsonSink
  pipeline: TransformPipeline
  ctx: EngineContext
  /** Abort (without end records) once total failures exceed this. */
  maxRowErrors?: number
}

export interface TransformRunSummary {
  header?: HeaderRecord
  rows: { read: number; ok: number; failed: number; dropped: number }
  batches: number
  /** Summed over all batches, in step order. */
  steps: StepTally[]
  cursor: Cursor
  /** maxRowErrors tripped; no end records were written. */
  aborted: boolean
  /** Present when at least one step reported LLM figures; summed over those steps. */
  llm?: LlmRunReport
}

/** Adds the steps' reports: counters summed, `estimatedUsd` null only when every estimate is null, `discovered` concatenated. */
function sumReports(reports: LlmRunReport[]): LlmRunReport {
  const total: LlmRunReport = {
    calls: 0,
    failedCalls: 0,
    sent: 0,
    cacheHits: 0,
    unclassified: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    estimatedUsd: null,
  }
  let usd: number | null = null
  let discovered: string[] | undefined
  for (const r of reports) {
    total.calls += r.calls
    total.failedCalls += r.failedCalls
    total.sent += r.sent
    total.cacheHits += r.cacheHits
    total.unclassified += r.unclassified
    total.inputTokens += r.inputTokens
    total.outputTokens += r.outputTokens
    total.cacheReadTokens += r.cacheReadTokens
    total.cacheWriteTokens += r.cacheWriteTokens
    if (r.estimatedUsd !== null) usd = (usd ?? 0) + r.estimatedUsd
    if (r.discovered) discovered = [...(discovered ?? []), ...r.discovered]
  }
  if (usd !== null) total.estimatedUsd = Math.round(usd * 10000) / 10000
  if (discovered) total.discovered = discovered
  return total
}

/**
 * NDJSON in, clean + failed NDJSON out. Output bytes depend only on the input
 * and the pipeline: identity, times and cursors are copied from the input,
 * never taken from `ctx`. Buffers one batch at a time.
 *
 * On abort, `rows` reflects processed rows; the outputs contain only checkpointed
 * batches plus the tripping batch's failures (pending, uncheckpointed).
 * `cursor` is then the last checkpointed batch's cursor (the durable resume point).
 */
export async function runTransform(opts: RunTransformOptions): Promise<TransformRunSummary> {
  const { out, failed, pipeline, ctx, maxRowErrors } = opts
  const summary: TransformRunSummary = {
    rows: { read: 0, ok: 0, failed: 0, dropped: 0 },
    batches: 0,
    steps: pipeline.steps.map((s) => ({
      id: s.id,
      kind: s.kind,
      in: 0,
      ok: 0,
      failed: 0,
      dropped: 0,
    })),
    cursor: NO_CURSOR,
    aborted: false,
  }
  /** The steps' llm figures, summed; absent when no step reports any. */
  const addLlm = (target: TransformRunSummary): void => {
    const reports = pipeline.steps.flatMap((step) => {
      const r = step.report?.()
      return r ? [r] : []
    })
    if (reports.length > 0) target.llm = sumReports(reports)
  }
  let buffer: RowEnvelope[] = []
  let header: HeaderRecord | undefined
  let lastCheckpointed: Cursor = NO_CURSOR

  for await (const rec of opts.records) {
    if (rec.type === 'header') {
      if (header) throw new TransformInputError('input has more than one header record')
      header = rec
      summary.header = rec
      const h = {
        runId: rec.runId,
        sourceId: rec.sourceId,
        stream: rec.stream,
        startedAt: rec.startedAt,
      }
      await out.header(h)
      await failed.header(h)
      continue
    }
    if (!header) throw new TransformInputError(`input has a ${rec.type} record before its header`)
    if (rec.type === 'failed') {
      throw new TransformInputError(
        'input contains failed records; transform does not re-transform a failed stream',
      )
    }
    if (rec.type === 'row') {
      buffer.push(rec.row)
      continue
    }
    if (rec.type === 'batch') {
      const outcome = await pipeline.apply(buffer, ctx)
      const read = buffer.length
      buffer = []
      summary.rows.read += read
      summary.rows.ok += outcome.ok.length
      summary.rows.failed += outcome.failed.length
      summary.rows.dropped += read - outcome.ok.length - outcome.failed.length
      outcome.tallies.forEach((t, i) => {
        const s = summary.steps[i]
        if (!s) return
        s.in += t.in
        s.ok += t.ok
        s.failed += t.failed
        s.dropped += t.dropped
      })
      if (maxRowErrors !== undefined && summary.rows.failed > maxRowErrors) {
        for (const f of outcome.failed) await failed.failure(f)
        summary.aborted = true
        summary.cursor = lastCheckpointed
        // Paid calls are reported even when the run aborts.
        addLlm(summary)
        return summary
      }
      for (const r of outcome.ok) await out.row(r)
      for (const f of outcome.failed) await failed.failure(f)
      const info = {
        batchId: rec.batchId,
        seq: rec.seq,
        streamId: rec.streamId,
        cursor: rec.cursor,
      }
      await out.checkpoint(info)
      await failed.checkpoint(info)
      lastCheckpointed = rec.cursor
      summary.batches += 1
      continue
    }
    // end
    if (buffer.length > 0) {
      throw new TransformInputError(`input has ${buffer.length} rows after its last batch record`)
    }
    await out.end({ finishedAt: rec.finishedAt })
    await failed.end({ finishedAt: rec.finishedAt })
    summary.cursor = rec.cursor
    addLlm(summary)
    await pipeline.finish(ctx)
    return summary
  }
  throw new TransformInputError('input ended without an end record (truncated extract)')
}
