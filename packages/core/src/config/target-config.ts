import type { JsonObject } from '../types/json.js'
import type { PipelineConfig } from './types.js'

/** The destination's own config: the target block minus id/type/write/ddl (those belong to the loop/CLI). */
export function targetEngineConfig(pipeline: PipelineConfig): JsonObject {
  const {
    id: _id,
    type: _type,
    write: _write,
    ddl: _ddl,
    ...rest
  } = pipeline.target ?? { id: '', type: '' }
  return structuredClone(rest)
}
