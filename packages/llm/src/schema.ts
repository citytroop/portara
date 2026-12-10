import type { JsonSchema } from '@portara-io/core'

import type { Taxonomy } from './taxonomy.js'

import { NEEDS_REVIEW } from './flags.js'

export interface RawAnswer {
  index: number
  categoryGroup: string
  category: string
  categoryDetail: string | null
  confidence: number
  note: string
  flags: string[]
}
export interface AnswerSet {
  answers: RawAnswer[]
}

/**
 * The structured-output schema. `flags` are the flag names the model may use
 * (the step's declared flags plus `needs-review`). Closed mode (taxonomy given): an enum per level
 * over the taxonomy's names, the detail enum plus null. Open mode: plain
 * strings. Every object is closed with all properties required, and no numeric
 * or string constraints appear (the API rejects them; checkAnswerShape and the
 * caller enforce ranges).
 */
export function answerSchema(
  taxonomy: Taxonomy | undefined,
  flags: readonly string[] = [NEEDS_REVIEW],
): JsonSchema {
  let categoryGroup: JsonSchema = { type: 'string' }
  let category: JsonSchema = { type: 'string' }
  let categoryDetail: JsonSchema = { anyOf: [{ type: 'string' }, { type: 'null' }] }
  if (taxonomy) {
    const cats = taxonomy.groups.flatMap((g) => g.categories)
    const details = cats.flatMap((c) => c.details)
    categoryGroup = { enum: taxonomy.groups.map((g) => g.name) }
    category = { enum: cats.map((c) => c.name) }
    categoryDetail =
      details.length > 0 ? { anyOf: [{ enum: details }, { type: 'null' }] } : { type: 'null' }
  }
  const item: JsonSchema = {
    type: 'object',
    additionalProperties: false,
    required: [
      'index',
      'categoryGroup',
      'category',
      'categoryDetail',
      'confidence',
      'note',
      'flags',
    ],
    properties: {
      index: { type: 'integer' },
      categoryGroup,
      category,
      categoryDetail,
      confidence: { type: 'number' },
      note: { type: 'string' },
      flags: { type: 'array', items: { enum: [...flags] } },
    },
  }
  return {
    type: 'object',
    additionalProperties: false,
    required: ['answers'],
    properties: { answers: { type: 'array', items: item } },
  }
}

/**
 * Client-side check of one answer against the schema's shape: index an integer
 * >= 0, confidence a number in [0, 1], strings where strings belong, flags a subset
 * of `flags`. Returns an error naming the first wrong field, or undefined.
 */
export function checkAnswerShape(
  a: unknown,
  flags: readonly string[] = [NEEDS_REVIEW],
): string | undefined {
  if (typeof a !== 'object' || a === null || Array.isArray(a)) return 'answer is not an object'
  const o = a as Record<string, unknown>
  if (typeof o.index !== 'number' || !Number.isInteger(o.index) || o.index < 0) {
    return 'index is not an integer >= 0'
  }
  if (typeof o.categoryGroup !== 'string') return 'categoryGroup is not a string'
  if (typeof o.category !== 'string') return 'category is not a string'
  if (o.categoryDetail !== null && typeof o.categoryDetail !== 'string') {
    return 'categoryDetail is not a string or null'
  }
  if (typeof o.confidence !== 'number' || !Number.isFinite(o.confidence)) {
    return 'confidence is not a number'
  }
  if (o.confidence < 0 || o.confidence > 1) {
    return `confidence ${String(o.confidence)} is not between 0 and 1`
  }
  if (typeof o.note !== 'string') return 'note is not a string'
  if (!Array.isArray(o.flags)) return 'flags is not an array'
  for (const f of o.flags) {
    if (typeof f !== 'string' || !flags.includes(f)) {
      return `flag ${JSON.stringify(f)} is not one of ${flags.join(', ')}`
    }
  }
  return undefined
}
