import { createHash } from 'node:crypto'
import { monotonicFactory } from 'ulid'

import type { JsonObject } from './types/json.js'

import { canonicalJson } from './canonical.js'

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex')
}

/**
 * Idempotency key for a row without a declared natural key:
 * sha256 of the canonicalized payload, namespaced by stream.
 * Field order, `undefined` properties and Date/bigint representations do not affect it.
 */
export function contentHashKey(payload: unknown, streamId: string, occurrence = 0): string {
  return sha256Hex(
    canonicalJson(
      occurrence > 0 ? ['ch', streamId, payload, occurrence] : ['ch', streamId, payload],
    ),
  )
}

export class MissingKeyFieldError extends Error {
  constructor(
    public readonly field: string,
    public readonly streamId: string,
  ) {
    super(`Key field "${field}" is missing or null in a row of stream "${streamId}"`)
    this.name = 'MissingKeyFieldError'
  }
}

/**
 * Idempotency key from declared natural-key fields, in declared order,
 * namespaced by stream. Values are canonicalized before hashing so `1` and
 * `"1"` differ but key order in the payload does not matter.
 * Throws MissingKeyFieldError when a key field is null or absent.
 */
export function naturalKey(payload: JsonObject, streamId: string, fields: string[]): string {
  const values = fields.map((field) => {
    const v = payload[field]
    if (v === undefined || v === null) throw new MissingKeyFieldError(field, streamId)
    return v
  })
  return sha256Hex(canonicalJson(['nk', streamId, values]))
}

const ulid = monotonicFactory()

/** ULID for runs; monotonic within a process so ids sort by creation. */
export function newRunId(): string {
  return ulid()
}

/** ULID for batches. */
export function newBatchId(): string {
  return ulid()
}
