import {
  type EngineContext,
  jsonLogger,
  newRunId,
  noopLogger,
  type PipelineConfig,
} from '@portara-io/core'
import { resolve } from 'node:path'

export interface CliContextOptions {
  /** Defaults to `<cwd>/.portara`. */
  workDir?: string
  /** Engine logs as JSON on stderr. Off by default so `--out -` keeps stderr for the report. */
  verbose?: boolean
}

/** The `EngineContext` a CLI command hands an engine: one run id, the project work dir, real time. */
export function makeCliContext(
  pipeline: PipelineConfig,
  opts: CliContextOptions = {},
): EngineContext {
  return {
    runId: newRunId(),
    sourceId: pipeline.source.id,
    workDir: resolve(opts.workDir ?? '.portara'),
    now: () => new Date(),
    logger: opts.verbose === true ? jsonLogger() : noopLogger,
  }
}
