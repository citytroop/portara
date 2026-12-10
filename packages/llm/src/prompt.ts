import type { JsonValue } from '@portara-io/core'

import type { NameBook } from './names.js'

import { type FlagSpec, resolveFlags } from './flags.js'
import { type Taxonomy, taxonomyText } from './taxonomy.js'

/** Bump when renderSystem's wording changes; part of the cache key. */
export const PROMPT_TEMPLATE_VERSION = 2

/** The allow-listed fields of one row, dotted paths as keys. */
export type SentRecord = Record<string, JsonValue>

export interface PromptInput {
  instructions: string
  taxonomy: Taxonomy | undefined
  promptVersion: number
  /** From resolveFlags(); omitted means `needs-review` only. */
  flags?: FlagSpec[]
}

/** The stable part: role, instructions verbatim, taxonomy (closed) or naming rules (open), answer rules with the flags. */
export function renderSystem(p: PromptInput): string {
  const flags = p.flags ?? resolveFlags()
  const parts: string[] = [
    'You are a data classifier. For each row you are given, assign a category.',
    `## Instructions\n\n${p.instructions}`,
  ]
  if (p.taxonomy) {
    parts.push(
      `## Taxonomy\n\nEvery answer must use these exact names. Each line is a group, a group > category, or a group > category > detail path; answer with the group, the category and, when the category has details, the detail (otherwise null).\n\n${taxonomyText(p.taxonomy)}`,
    )
  } else {
    parts.push(
      '## Naming\n\nPropose a group, a category and, optionally, a detail in your own words. When the message lists names already in use, prefer one of them when it fits, and add a new name only when none fits.',
    )
  }
  parts.push(
    [
      '## Answer',
      '',
      'Give exactly one answer per index in the message, each with the index it answers.',
      '- confidence: your own estimate between 0 and 1 that the category is right.',
      '- note: one short sentence giving the reason.',
      '- flags: zero or more of the following, each meaning:',
      ...flags.map((f) => `- ${f.name}: ${f.meaning}`),
    ].join('\n'),
  )
  parts.push(`Prompt version: ${p.promptVersion}`)
  return parts.join('\n\n')
}

/** The per-call part: known names first (open mode), then one JSON line per item. */
export function renderUser(items: SentRecord[], known?: ReturnType<NameBook['snapshot']>): string {
  const lines = items.map((sent, i) =>
    JSON.stringify(Object.assign({ index: i }, sent, { index: i })),
  )
  const blocks: string[] = []
  if (known && known.length > 0) {
    const names: string[] = []
    for (const g of known) {
      names.push(g.name)
      for (const c of g.categories) {
        names.push(`${g.name} > ${c.name}`)
        for (const d of c.details) names.push(`${g.name} > ${c.name} > ${d}`)
      }
    }
    blocks.push(
      `Names already in use (prefer one of these when it fits):\n${names.join('\n')}\n\nRows:`,
    )
  }
  blocks.push(lines.join('\n'))
  return blocks.join('\n')
}
