import type { JsonValue } from '@portara-io/core'

export type QuestionKind =
  'text' | 'number' | 'boolean' | 'choice' | 'secret' | 'column' | 'columns' | 'map' | 'raw'

export type QuestionGroup =
  | 'engine'
  | 'identity'
  | 'source'
  | 'auth'
  | 'pagination'
  | 'streams'
  | 'fields'
  | 'fieldMap'
  | 'key'
  | 'incremental'
  | 'other'

export interface QuestionOption {
  value: JsonValue
  label?: string
  description?: string
  /** On the `/source/type` question only: the engine's interface and domain, for the terminal's three-step prompt. */
  interface?: string
  domain?: string
}

/** One thing the interview needs to know, addressed like a `validate` error (specs/draft-protocol.md, "Question"). */
export interface Question {
  /** JSON pointer into the pipeline document. */
  property: string
  message: string
  kind: QuestionKind
  options?: QuestionOption[]
  default?: JsonValue
  /** Of the default, when it came from detection. */
  confidence?: number
  required: boolean
  group: QuestionGroup
}

/** Pipeline-document pointer → answer. The `--answers` file. */
export type Answers = Record<string, JsonValue>

export type DraftStatus = 'complete' | 'needs-answers' | 'invalid'

/** The group a pointer belongs to, for ordering and for an agent's grouping. */
export function groupOf(pointer: string): QuestionGroup {
  if (pointer === '/source/type') return 'engine'
  if (pointer === '/pipeline' || pointer === '/source/id') return 'identity'
  const under = (p: string): boolean => pointer === p || pointer.startsWith(`${p}/`)
  if (under('/source/auth')) return 'auth'
  if (under('/source/pagination')) return 'pagination'
  if (under('/source/streams')) return 'streams'
  if (under('/source/fields')) return 'fields'
  if (under('/source/fieldMap')) return 'fieldMap'
  if (under('/key')) return 'key'
  if (under('/incremental')) return 'incremental'
  if (under('/source')) return 'source'
  return 'other'
}

/** The one form a secret answer is accepted in (specs/draft-protocol.md, "The answers file"): a `${env.NAME}` reference, nothing around it. */
export const ENV_REF = /^\$\{env\.[A-Za-z_][A-Za-z0-9_]*\}$/

/** A secret question explains itself: what it is, and the one form its answer takes (specs/draft-protocol.md, "The answers file"). */
export function secretMessage(label: string | undefined): string {
  const tail =
    'write the name of the environment variable that holds it, as ${env.NAME}; the value itself is never written to the recipe.'
  if (label === undefined || label === '') return tail
  return label.endsWith(tail) ? label : `${label} — ${tail}`
}
