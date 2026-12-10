import type { JsonValue } from '@portara-io/core'

const MAX = 32

/** A letter of any script → A, a digit → 9, whitespace → _, anything else kept; truncated at 32 (specs/source-profile.md, "Rules"). */
export function shapeOf(value: JsonValue): string | undefined {
  let text: string
  if (typeof value === 'string') text = value
  else if (typeof value === 'number') text = String(value)
  else return undefined
  let out = ''
  for (const ch of text) {
    if (out.length >= MAX) return `${out}…`
    if (/\p{L}/u.test(ch)) out += 'A'
    else if (/\p{Nd}/u.test(ch)) out += '9'
    else if (/\s/u.test(ch)) out += '_'
    else out += ch
  }
  return out
}
