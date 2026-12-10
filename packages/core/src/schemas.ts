import addFormats from 'ajv-formats'
import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js'

import type { PipelineConfig } from './config/types.js'
import type { JsonSchema } from './types/json.js'
import type { ConnectorManifest } from './types/manifest.js'
import type { SourceProfile } from './types/profile.js'
import type { RowEnvelope } from './types/row.js'

import connectorManifestSchema from '../schemas/connector-manifest.schema.json' with { type: 'json' }
import cursorSchema from '../schemas/cursor.schema.json' with { type: 'json' }
import ndjsonRecordSchema from '../schemas/ndjson-record.schema.json' with { type: 'json' }
import pipelineSchema from '../schemas/pipeline.schema.json' with { type: 'json' }
import rowEnvelopeSchema from '../schemas/row-envelope.schema.json' with { type: 'json' }
import sourceProfileSchema from '../schemas/source-profile.schema.json' with { type: 'json' }
import { type NdjsonRecord } from './ndjson/records.js'

/** The contract's JSON Schema documents (also published as `@portara-io/core/schemas/*.json`). */
export const schemas = {
  cursor: cursorSchema as JsonSchema & { $id: string },
  rowEnvelope: rowEnvelopeSchema as JsonSchema & { $id: string },
  ndjsonRecord: ndjsonRecordSchema as JsonSchema & { $id: string },
  connectorManifest: connectorManifestSchema as JsonSchema & { $id: string },
  pipeline: pipelineSchema as JsonSchema & { $id: string },
  sourceProfile: sourceProfileSchema as JsonSchema & { $id: string },
} as const

/** A validation problem addressed by JSON pointer, so an agent can self-correct its config. */
export interface ValidationIssue {
  /** JSON pointer into the validated document ('' = the root). */
  path: string
  message: string
  /** The schema keyword (or 'env' / 'yaml' for loader errors). */
  keyword?: string
}

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; errors: ValidationIssue[] }

const ajv = new Ajv2020({
  allErrors: true,
  strict: true,
  // `if: {mode: merge} then: {required: [keys]}` is a legitimate conditional-required pattern.
  strictRequired: false,
  useDefaults: true,
  discriminator: false,
  schemas: [
    schemas.cursor,
    schemas.rowEnvelope,
    schemas.ndjsonRecord,
    schemas.connectorManifest,
    schemas.pipeline,
    schemas.sourceProfile,
  ],
})
addFormats.default(ajv)
// Interview hints a manifest may put on any schema node. Strict
// mode rejects unknown keywords, so it is registered as metadata with a
// meta-schema: a mistyped hint fails at compile time, not silently.
ajv.addKeyword({
  keyword: 'x-portara',
  metaSchema: {
    type: 'object',
    additionalProperties: false,
    properties: { ask: { enum: ['secret', 'column', 'columns'] } },
  },
})

function compiled<T>(id: string): ValidateFunction<T> {
  const fn = ajv.getSchema<T>(id)
  if (!fn) throw new Error(`schema not registered: ${id}`)
  return fn
}

/** Plain-words messages for schema patterns whose raw regex would mean nothing to a reader. */
const PATTERN_MESSAGES: Record<string, string> = {
  // pipeline.schema.json `plugins` items
  '^(?!/)': 'must be a package name or a ./ relative path, not an absolute path',
}

/** Convert ajv errors into pointer-addressed issues, folding `required`/`additionalProperties` into the property's own path. */
export function toIssues(errors: ErrorObject[] | null | undefined): ValidationIssue[] {
  const seen = new Set<string>()
  const out: ValidationIssue[] = []
  for (const err of errors ?? []) {
    let path = err.instancePath
    let message = err.message ?? 'is invalid'
    if (err.keyword === 'required') {
      path = `${path}/${(err.params as { missingProperty: string }).missingProperty}`
      message = 'is required'
    } else if (err.keyword === 'additionalProperties') {
      path = `${path}/${(err.params as { additionalProperty: string }).additionalProperty}`
      message = 'is not a known property'
    } else if (err.keyword === 'pattern') {
      message = PATTERN_MESSAGES[(err.params as { pattern: string }).pattern] ?? message
    } else if (err.keyword === 'enum') {
      message = `${message}: ${JSON.stringify((err.params as { allowedValues: unknown[] }).allowedValues)}`
    }
    const key = `${path}|${err.keyword}|${message}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ path, message, keyword: err.keyword })
  }
  return out
}

function validateWith<T>(id: string, input: unknown): ValidationResult<T> {
  const fn = compiled<T>(id)
  // useDefaults mutates; validate a copy so callers keep their input untouched.
  const value = structuredClone(input) as T
  return fn(value) ? { ok: true, value } : { ok: false, errors: toIssues(fn.errors) }
}

export function validateManifest(input: unknown): ValidationResult<ConnectorManifest> {
  return validateWith<ConnectorManifest>(schemas.connectorManifest.$id, input)
}

export function validateRowEnvelope(input: unknown): ValidationResult<RowEnvelope> {
  return validateWith<RowEnvelope>(schemas.rowEnvelope.$id, input)
}

export function validateNdjsonRecord(input: unknown): ValidationResult<NdjsonRecord> {
  return validateWith<NdjsonRecord>(schemas.ndjsonRecord.$id, input)
}

export function validatePipelineConfig(input: unknown): ValidationResult<PipelineConfig> {
  return validateWith<PipelineConfig>(schemas.pipeline.$id, input)
}

export function validateSourceProfile(input: unknown): ValidationResult<SourceProfile> {
  return validateWith<SourceProfile>(schemas.sourceProfile.$id, input)
}

/** Compile an arbitrary schema (e.g. a manifest's configSchema) into a validator returning issues. */
export function compileValidator<T = unknown>(
  schema: JsonSchema,
): (input: unknown) => ValidationResult<T> {
  const fn = ajv.compile<T>(schema)
  return (input) => {
    const value = structuredClone(input) as T
    return fn(value) ? { ok: true, value } : { ok: false, errors: toIssues(fn.errors) }
  }
}
