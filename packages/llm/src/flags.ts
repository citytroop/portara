import { LlmConfigError } from './errors.js'

/** The one flag the step itself adds (low confidence, unclassified rows); always available to the model. */
export const NEEDS_REVIEW = 'needs-review'
const NEEDS_REVIEW_MEANING = 'a person should look at this row before it is relied on'

/** One review flag the model may attach to an answer, with the meaning shown to it. */
export interface FlagSpec {
  name: string
  meaning: string
}

const FLAG_NAME = /^[a-z0-9][a-z0-9-]*$/

/**
 * The flags of one step: the declared ones in their order, then `needs-review`
 * unless it was declared (a declared meaning replaces the built-in one). A name
 * is lower-case letters, digits and dashes; a meaning is one non-empty line.
 */
export function resolveFlags(declared?: Record<string, string>): FlagSpec[] {
  const flags: FlagSpec[] = []
  for (const [name, meaning] of Object.entries(declared ?? {})) {
    if (!FLAG_NAME.test(name)) {
      throw new LlmConfigError(
        `flag name ${JSON.stringify(name)} must be lower-case letters, digits and dashes`,
      )
    }
    if (typeof meaning !== 'string' || meaning.trim() === '' || /[\r\n]/.test(meaning)) {
      throw new LlmConfigError(`flag "${name}" needs a meaning: one non-empty line of text`)
    }
    flags.push({ name, meaning: meaning.trim() })
  }
  if (!flags.some((f) => f.name === NEEDS_REVIEW)) {
    flags.push({ name: NEEDS_REVIEW, meaning: NEEDS_REVIEW_MEANING })
  }
  return flags
}
