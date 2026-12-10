import type { ConnectorManifest, JsonObject, JsonValue, ValidationIssue } from '@portara-io/core'

import type { Answers, Question, QuestionKind, QuestionOption } from '../interview/question.js'

import { groupOf, secretMessage } from '../interview/question.js'
import { invalidSecrets, secretSchemaAt } from '../interview/secret.js'
import { kindOf, schemaAt } from '../interview/walker.js'
import { deleteAt, joinPointer, splitPointer } from '../pointer.js'
import { enginePointer } from '../render/pointer-map.js'

const obj = (v: JsonValue | undefined): JsonObject | undefined =>
  v !== undefined && v !== null && typeof v === 'object' && !Array.isArray(v) ? v : undefined

/**
 * A `required` issue for a property that only an `anyOf` alternative requires
 * (`bookingDate` in `anyOf: [{ required: [bookingDate] }, { required: [valueDate] }]`):
 * any one of the alternatives answers it, so none of them is required on its own.
 */
function isAlternative(manifest: ConnectorManifest, engineConfig: JsonObject, ep: string): boolean {
  const segs = splitPointer(ep)
  const name = segs.pop()
  if (name === undefined) return false
  const parent = schemaAt(manifest.configSchema, joinPointer(segs), engineConfig)
  const anyOf = parent?.['anyOf']
  if (!Array.isArray(anyOf)) return false
  const own = Array.isArray(parent?.['required']) ? (parent['required'] as JsonValue[]) : []
  if (own.includes(name)) return false
  return anyOf.some((alt) => {
    const req = obj(alt)?.['required']
    return Array.isArray(req) && req.includes(name)
  })
}

/**
 * Every validation error becomes a question at its pointer (specs/draft-protocol.md, "Validation and the trial"). A
 * previous answer is shown as the default, except for a secret, whose question
 * explains the `${env.NAME}` form and never echoes what was given. A parent's
 * issue is dropped when one of its children has its own: the child's question
 * is the one that can be answered.
 */
export function questionsFromIssues(
  issues: ValidationIssue[],
  manifest: ConnectorManifest,
  engineConfig: JsonObject,
  columns: string[],
  answers: Answers,
): Question[] {
  const out: Question[] = []
  const seen = new Set<string>()
  const hasChild = (path: string): boolean =>
    issues.some((i) => i.path.startsWith(path === '' ? '/' : `${path}/`) && i.path !== path)
  for (const issue of issues) {
    if (seen.has(issue.path)) continue
    seen.add(issue.path)
    if (hasChild(issue.path)) continue
    const ep = enginePointer(issue.path)
    // A secret is decided by the schema at the pointer (any strategy branch), whatever the
    // issue's keyword: an `additionalProperties` issue at a secret pointer is still a secret.
    const secret =
      ep === undefined || ep === '' ? undefined : secretSchemaAt(manifest.configSchema, ep)
    const schema =
      ep === undefined || issue.keyword === 'additionalProperties'
        ? undefined
        : schemaAt(manifest.configSchema, ep, engineConfig)
    const typed: { kind: QuestionKind; options?: QuestionOption[] } =
      secret !== undefined
        ? { kind: 'secret' }
        : schema === undefined
          ? { kind: issue.path === '/pipeline' || issue.path === '/source/id' ? 'text' : 'raw' }
          : kindOf(schema, columns)
    // A previous object or array answer is echoed without any secret it carries in a form other than `${env.NAME}`.
    let previous = answers[issue.path]
    if (
      previous !== undefined &&
      previous !== null &&
      typeof previous === 'object' &&
      ep !== undefined
    ) {
      const bad = invalidSecrets(manifest.configSchema, previous, ep)
      if (bad.includes('')) previous = undefined
      else if (bad.length > 0) {
        const copy = structuredClone(previous)
        for (const p of bad) deleteAt(copy as JsonObject, p)
        previous = copy
      }
    }
    const required = !(
      issue.keyword === 'required' &&
      ep !== undefined &&
      isAlternative(manifest, engineConfig, ep)
    )
    out.push({
      property: issue.path,
      message:
        secret === undefined
          ? issue.message
          : secretMessage(
              (secret['description'] as string | undefined) ?? splitPointer(ep ?? '').pop(),
            ),
      kind: typed.kind,
      ...(typed.options === undefined ? {} : { options: typed.options }),
      // A secret's previous answer is never echoed: it may be the value itself.
      ...(previous === undefined || typed.kind === 'secret' ? {} : { default: previous }),
      required,
      group: groupOf(issue.path),
    })
  }
  return out
}
