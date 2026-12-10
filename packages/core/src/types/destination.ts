import type { EngineContext } from './engine.js'
import type { JsonSchema, JsonValue } from './json.js'
import type { ConnectorManifest } from './manifest.js'
import type { RowEnvelope } from './row.js'
import type { ErrorClass, RowFailure } from './transform.js'

import { ERROR_CODES } from '../errors.js'

/**
 * `merge` MUST be a true upsert (ON CONFLICT / MERGE / replaceOne upsert).
 * This single rule is what makes retry-failed, resume-with-overlap and
 * rerun-after-crash safe.
 */
export type WriteDisposition =
  { mode: 'append' } | { mode: 'merge'; keys: string[] } | { mode: 'replace' }

export type ColumnKind = 'boolean' | 'integer' | 'number' | 'string' | 'timestamp' | 'json'

/** The column holding `meta.idempotencyKey` in every destination table. */
export const KEY_COLUMN = '_portara_key'

/** Map one effective-schema property to the kind a destination stores. */
export function columnKindOf(prop: JsonSchema): ColumnKind {
  const t = (prop as { type?: unknown }).type
  const types = Array.isArray(t) ? t : [t]
  if (types.includes('object') || types.includes('array')) return 'json'
  if (types.includes('boolean')) return 'boolean'
  if (types.includes('integer')) return 'integer'
  if (types.includes('number')) return 'number'
  if (types.includes('string') && (prop as { format?: unknown }).format === 'date-time')
    return 'timestamp'
  return 'string'
}

/** The JSON Schema the load engine emits for one column of `kind`. */
export function columnSchemaOf(kind: ColumnKind): JsonSchema {
  if (kind === 'timestamp') return { type: 'string', format: 'date-time' }
  if (kind === 'json') return { type: ['object', 'array'] }
  return { type: kind }
}

export interface SchemaDiff {
  createTable: boolean
  addColumns: { name: string; type: string }[]
  alterColumns: { name: string; from: string; to: string }[]
  /** Columns present in the target but absent from the source schema; never dropped automatically. */
  extraColumns: string[]
  /** The exact DDL prepare() will execute, in order; [] for file targets. */
  statements: string[]
}

export interface WriteResult {
  written: number
  /** Rows the destination could not write, isolated (e.g. by batch bisection). */
  failed: RowFailure[]
}

export interface DestinationConnector {
  /** Powers `portara dry-run`. */
  diff(stream: string, schema: JsonSchema, disposition: WriteDisposition): Promise<SchemaDiff>
  /** Executes exactly diff().statements. */
  prepare(stream: string, schema: JsonSchema, disposition: WriteDisposition): Promise<void>
  writeBatch(
    stream: string,
    rows: RowEnvelope[],
    disposition: WriteDisposition,
  ): Promise<WriteResult>
  count(stream: string): Promise<number>
  /** Always called once by the loop: 'commit' on success, 'rollback' on abort/error. */
  finish?(outcome: 'commit' | 'rollback'): Promise<void>
  checksum?(stream: string, fields: string[]): Promise<string>
  close?(): Promise<void>
}

export interface DestinationEngineModule<C = unknown> {
  /** `kind: 'destination'`. */
  manifest: ConnectorManifest
  create(config: C, ctx: EngineContext): DestinationConnector | Promise<DestinationConnector>
}

/** A write the destination refused. scope 'row' → the loop bisects; 'run' → the run fails. */
export class DestinationWriteError extends Error {
  readonly code = ERROR_CODES.destinationWrite
  readonly scope: 'row' | 'run'
  readonly errorClass: ErrorClass
  readonly detail?: JsonValue

  constructor(
    message: string,
    opts: { scope: 'row' | 'run'; errorClass?: ErrorClass; detail?: JsonValue; cause?: unknown },
  ) {
    super(message, opts.cause === undefined ? undefined : { cause: opts.cause })
    this.name = 'DestinationWriteError'
    this.scope = opts.scope
    this.errorClass = opts.errorClass ?? 'terminal'
    if (opts.detail !== undefined) this.detail = opts.detail
  }
}

/** The target's configuration is unusable (CSV header mismatch, bad DSN shape). CLI maps to exit 3. */
export class DestinationConfigError extends Error {
  readonly code = ERROR_CODES.destinationConfig

  constructor(message: string) {
    super(message)
    this.name = 'DestinationConfigError'
  }
}

/**
 * The universal rule for a `merge` key list: `KEY_COLUMN` holds `meta.idempotencyKey`
 * and is never a payload field, so it cannot be combined with payload columns. The
 * combination asks for an upsert no target can perform — Postgres finds no unique
 * index matching the conflict target, and MySQL ignores the list and merges on the
 * primary key instead — so it is refused as a configuration error.
 */
export function assertMergeKeys(disposition: WriteDisposition): void {
  if (disposition.mode !== 'merge') return
  const payloadKeys = disposition.keys.filter((k) => k !== KEY_COLUMN)
  if (payloadKeys.length === 0 || payloadKeys.length === disposition.keys.length) return
  throw new DestinationConfigError(
    `merge keys mix ${KEY_COLUMN} with the payload column(s) ${payloadKeys.join(', ')}: ` +
      `merge on keys: [${KEY_COLUMN}] (the receipt number, computed at extraction) ` +
      `or on the payload columns alone — not both`,
  )
}
