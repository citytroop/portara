import type { EngineContext, RowEnvelope } from '@portara-io/core'

import { newRunId, noopLogger } from '@portara-io/core'

export const ctx: EngineContext = {
  runId: 'r',
  sourceId: 's',
  workDir: '/tmp',
  now: () => new Date(0),
  logger: noopLogger,
}

/** A context with a fresh run id and the real clock. */
export function makeCtx(): EngineContext {
  return {
    runId: newRunId(),
    sourceId: 's',
    workDir: '/tmp',
    now: () => new Date(),
    logger: noopLogger,
  }
}

export function row(payload: Record<string, unknown>, key = 'k'): RowEnvelope {
  return {
    payload: payload as never,
    meta: {
      idempotencyKey: key,
      sourceId: 's',
      streamId: 'main',
      runId: 'r',
      batchId: 'b',
      ordinal: 0,
      extractedAt: '2026-01-01T00:00:00.000Z',
    },
  }
}
