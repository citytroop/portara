import type {
  EngineContext,
  RowEnvelope,
  RowFailure,
  TransformResult,
  ValidationIssue,
} from '@portara-io/core'
import type { ClassifyProvider, LlmRunReport } from '@portara-io/llm'

export type TransformStepKind =
  'map' | 'filter' | 'derive' | 'lookup' | 'rules' | 'script' | 'llm-classify'
export const TRANSFORM_STEP_KINDS: readonly TransformStepKind[] = [
  'map',
  'filter',
  'derive',
  'lookup',
  'rules',
  'script',
  'llm-classify',
]

/** A compiled step: id is `<index>:<kind>`, e.g. `0:map`. */
export interface CompiledStep {
  id: string
  kind: TransformStepKind
  apply(rows: RowEnvelope[], ctx: EngineContext): Promise<TransformResult>
  /** After the last batch of a run that ended normally. */
  finish?(ctx: EngineContext): Promise<void>
  /** Step-specific figures for the run summary. */
  report?(): LlmRunReport | undefined
}

export interface StepTally {
  id: string
  kind: TransformStepKind
  in: number
  ok: number
  failed: number
  /** Rows kept out of `ok` without a failure — only `filter` and `script` may be non-zero. */
  dropped: number
}

export interface BatchOutcome {
  ok: RowEnvelope[]
  failed: RowFailure[]
  tallies: StepTally[]
}

export interface TransformPipeline {
  steps: CompiledStep[]
  apply(rows: RowEnvelope[], ctx: EngineContext): Promise<BatchOutcome>
  /** After a run that ended normally (not after an abort): every step's `finish`, in step order. */
  finish(ctx: EngineContext): Promise<void>
}

export interface CompileOptions {
  /** Lookup tables, rules files and script modules resolve against this (the pipeline YAML's directory). */
  baseDir: string
  llm?: {
    /** Replaces the Anthropic provider (tests, verify script). */
    provider?: ClassifyProvider
  }
}

export type CompileResult =
  { ok: true; pipeline: TransformPipeline } | { ok: false; errors: ValidationIssue[] }

/** A script broke the engine contract (changed meta, invented rows). A bug, not data: fails the run. */
export class TransformContractError extends Error {
  constructor(
    public readonly stepId: string,
    detail: string,
  ) {
    super(`${stepId}: ${detail}`)
    this.name = 'TransformContractError'
  }
}
