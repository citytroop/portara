import type { JsonObject, JsonSchema, JsonValue } from '@portara-io/core'

import { joinPointer, splitPointer } from '../pointer.js'
import { ENV_REF } from './question.js'
import { resolveRef } from './walker.js'

const obj = (v: JsonValue | undefined): JsonObject | undefined =>
  v !== undefined && v !== null && typeof v === 'object' && !Array.isArray(v) ? v : undefined

export const isSecretSchema = (s: JsonSchema): boolean => obj(s['x-portara'])?.['ask'] === 'secret'

/** The schema itself and every `oneOf`/`anyOf`/`allOf` alternative under it, resolved. */
function alternatives(root: JsonSchema, schemaIn: JsonSchema): JsonSchema[] {
  const schema = resolveRef(root, schemaIn)
  const out = [schema]
  for (const k of ['oneOf', 'anyOf', 'allOf']) {
    const alts = schema[k]
    if (!Array.isArray(alts)) continue
    for (const a of alts) {
      const s = obj(a)
      if (s !== undefined) out.push(...alternatives(root, s))
    }
  }
  return out
}

/** The child schemas for one segment, across every alternative (the union: a secret in any branch counts). */
function childrenOf(schemas: JsonSchema[], seg: string): JsonSchema[] {
  const out: JsonSchema[] = []
  for (const s of schemas) {
    const next =
      obj(s['properties'])?.[seg] ??
      (/^(0|[1-9][0-9]*|-)$/.test(seg) ? s['items'] : undefined) ??
      (typeof s['additionalProperties'] === 'object' ? s['additionalProperties'] : undefined)
    const n = obj(next)
    if (n !== undefined) out.push(n)
  }
  return out
}

/** Every alternative schema at an engine-space pointer, through any strategy branch on the way. */
function schemasAt(root: JsonSchema, pointer: string): JsonSchema[] {
  let schemas = alternatives(root, root)
  for (const seg of splitPointer(pointer)) {
    schemas = childrenOf(schemas, seg).flatMap((s) => alternatives(root, s))
    if (schemas.length === 0) break
  }
  return schemas
}

/**
 * The secret schema at an engine-space pointer, if any alternative on the way
 * marks it `x-portara: { ask: secret }`. Every strategy branch is considered,
 * not only the chosen one: a secret answered under the wrong strategy is still a secret.
 */
export function secretSchemaAt(root: JsonSchema, pointer: string): JsonSchema | undefined {
  return schemasAt(root, pointer).find(isSecretSchema)
}

/**
 * Every pointer (relative to `at`) in `value`, the value at engine-space pointer
 * `at`, that holds a secret in any form but `${env.NAME}`: any other string, any
 * non-string, wherever it came from (specs/draft-protocol.md, "The answers file").
 */
export function invalidSecrets(root: JsonSchema, value: JsonValue, at = ''): string[] {
  const out: string[] = []
  const visit = (all: JsonSchema[], v: JsonValue, segs: string[]): void => {
    if (all.length === 0) return
    if (all.some(isSecretSchema)) {
      if (typeof v !== 'string' || !ENV_REF.test(v)) out.push(joinPointer(segs))
      return
    }
    const next = (seg: string): JsonSchema[] =>
      childrenOf(all, seg).flatMap((s) => alternatives(root, s))
    if (Array.isArray(v)) {
      v.forEach((item, i) => {
        visit(next(String(i)), item, [...segs, String(i)])
      })
    } else if (v !== null && typeof v === 'object') {
      for (const [k, child] of Object.entries(v)) visit(next(k), child, [...segs, k])
    }
  }
  visit(schemasAt(root, at), value, [])
  return out
}
