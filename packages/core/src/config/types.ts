import type { JsonObject } from '../types/json.js'

/** `source:` / `target:` block; the connector manifest validates the connector-specific rest. */
export interface ConnectorBlock extends JsonObject {
  id: string
  type: string
}

export interface WriteConfig extends JsonObject {
  mode: 'append' | 'merge' | 'replace'
  keys?: string[]
}

export interface TargetBlock extends ConnectorBlock {
  write?: WriteConfig
  ddl?: 'managed' | 'none'
}

/** Typed view of a validated pipeline YAML (skeleton; grows with M4). */
export interface PipelineConfig {
  version: 1
  pipeline: string
  description?: string
  mode: 'migration' | 'sync'
  /** npm package names or ./relative paths of connector plugins, loaded before `source.type` / `target.type` resolve. */
  plugins?: string[]
  source: ConnectorBlock
  target?: TargetBlock
  schema?: {
    mode?: 'infer' | 'declared'
    sampleRows?: number
    onConflict?: 'widen' | 'exception' | 'fail'
  }
  key?: { fields?: string[]; strategy?: string }
  incremental?: {
    cursorField?: string
    overlap?: string
    overlapDays?: number
    overlapRows?: number
  }
  transforms?: JsonObject[]
  exceptions?: {
    policy?: 'continue' | 'fail'
    maxRowErrors?: number
    replayOpenOnNextRun?: boolean
    maxAttempts?: number
  }
  reconcile?: {
    counts?: boolean
    checksums?: string[]
    window?: boolean
    full?: { every?: string }
  }
  schedule?: { cron: string; timezone?: string; lock?: boolean }
  staging?: { retain?: string }
}
