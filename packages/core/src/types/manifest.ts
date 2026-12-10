import type { CursorKind } from './cursor.js'
import type { JsonObject, JsonSchema } from './json.js'

/** One entry of a strategy catalog (e.g. auth: jwt-rs256, pagination: continuation-key). */
export interface StrategyDescriptor {
  id: string
  description: string
  /** JSON Schema of this strategy's parameters inside the engine YAML. */
  paramsSchema: JsonSchema
}

export interface ConnectorCapabilities {
  /** Source: can resume from a cursor. */
  incremental: boolean
  /** Source: the cursor kinds this engine emits. */
  cursorKinds: CursorKind[]
  /** Source: streams come with a declared schema (vs. inferred). */
  declaredSchema: boolean
  /** Source: caches raw responses on disk for replay. */
  rawResponseCache?: boolean
  /** Destination: `merge` is a true upsert. */
  merge?: boolean
  /** Destination: can create/alter tables. */
  managedDdl?: boolean
  /** Destination: the write modes it supports. */
  writeModes?: ('append' | 'merge' | 'replace')[]
  /** Destination: supports checksum reconcile. */
  checksum?: boolean
}

/**
 * Static, machine-readable description of an engine. The single source of
 * truth for `portara validate`, the config-build interview (M3) and generated
 * docs (M6). Validated by `schemas/connector-manifest.schema.json`.
 */
export interface ConnectorManifest {
  manifestVersion: 1
  /** The `type:` value users write in YAML, e.g. `csv`, `rest`, or a plugin's own id. */
  id: string
  kind: 'source' | 'destination'
  displayName: string
  /** Package version the manifest was built from. */
  version: string
  description?: string
  /** The kind of source the engine reads; drives the opening question of `portara draft` (M3). */
  interface?: 'file' | 'api' | 'database'
  /** A specific function the engine serves, e.g. `ledger`; absent for a generic engine. */
  domain?: string
  /** JSON Schema (draft 2020-12) of the engine's YAML block. */
  configSchema: JsonSchema
  capabilities: ConnectorCapabilities
  /** Strategy catalogs keyed by category, e.g. { auth: [...], pagination: [...] }. */
  strategies?: Record<string, StrategyDescriptor[]>
  examples: ManifestExample[]
}

export interface ManifestExample {
  title: string
  config: JsonObject
}
