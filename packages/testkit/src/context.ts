import { type EngineContext, newRunId, noopLogger } from '@portara-io/core'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export interface ContextOptions {
  sourceId?: string
  runId?: string
  workDir?: string
  now?: () => Date
}

/** An EngineContext for tests: fresh ULID run id, temp work dir, silent logger. */
export function makeEngineContext(opts: ContextOptions = {}): EngineContext {
  return {
    runId: opts.runId ?? newRunId(),
    sourceId: opts.sourceId ?? 'test-source',
    workDir: opts.workDir ?? mkdtempSync(join(tmpdir(), 'portara-work-')),
    now: opts.now ?? (() => new Date()),
    logger: noopLogger,
  }
}
