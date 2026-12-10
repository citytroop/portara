import type { EngineContext } from './engine.js'
import type { JsonObject, JsonSchema, JsonValue } from './json.js'
import type { RowEnvelope } from './row.js'

/** `retryable` failures are replayed by `retry-failed`; `terminal` ones need a human disposition. */
export type ErrorClass = 'retryable' | 'terminal'

export interface RowFailure {
  row: RowEnvelope
  stepId: string
  errorClass: ErrorClass
  message: string
  detail?: JsonValue
}

/** Poison rows are split off; a batch never halts on a single bad row. */
export interface TransformResult {
  ok: RowEnvelope[]
  failed: RowFailure[]
}

/** The step contract. Tier-1 steps and Tier-2 scripts live in @portara-io/transform (M4). */
export interface TransformStep {
  id: string
  apply(rows: RowEnvelope[], ctx: EngineContext): Promise<TransformResult>
}

/** One entry of the transform step catalog — StrategyDescriptor's sibling. */
export interface TransformStepDescriptor {
  kind: string
  description: string
  /** JSON Schema of the step's value inside a `transforms:` entry. */
  paramsSchema: JsonSchema
  example: JsonObject
}
