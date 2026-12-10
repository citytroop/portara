import type { ConnectorManifest, JsonObject, JsonValue } from '@portara-io/core'

import type { Prefill } from '../prefill/detection.js'
import type { Answers, Question, QuestionKind, QuestionOption } from './question.js'

import { deleteAt, getAt, joinPointer, setAt, splitPointer } from '../pointer.js'
import { enginePointer, pipelinePointer } from '../render/pointer-map.js'
import { groupOf, secretMessage } from './question.js'
import { invalidSecrets } from './secret.js'
import { kindOf, schemaAt, walkConfig } from './walker.js'

export interface InterviewInput {
  manifest: ConnectorManifest
  prefill: Prefill
  answers: Answers
  identityDefaults?: { pipeline?: string; sourceId?: string }
  askOptional?: boolean
}

export interface InterviewPlan {
  engineConfig: JsonObject
  identity: { pipeline?: string; sourceId?: string }
  open: Question[]
  answered: number
}

const IDENTITY: { property: string; key: 'pipeline' | 'sourceId'; message: string }[] = [
  { property: '/pipeline', key: 'pipeline', message: 'Pipeline name' },
  {
    property: '/source/id',
    key: 'sourceId',
    message: 'Source id (part of every row; choose once)',
  },
]

const rawKind = (): { kind: QuestionKind; options?: QuestionOption[] } => ({ kind: 'raw' })

const isIndex = (s: string | undefined): boolean => s !== undefined && /^(0|[1-9][0-9]*)$/.test(s)

/**
 * Stateless: the engine config is rebuilt from the pre-fill and the answers on
 * every call, then every open question is listed (specs/draft-protocol.md). An answer at
 * any pointer the schema admits is applied, asked or not; a stray one is left
 * for the validate loop to report at its pointer.
 */
export function planInterview(input: InterviewInput): InterviewPlan {
  const { manifest, prefill, answers } = input
  const askOptional = input.askOptional ?? false
  const root = manifest.configSchema
  const config = structuredClone(prefill.config)
  const identity: InterviewPlan['identity'] = {}
  let answered = 0

  for (const [pointer, value] of Object.entries(answers)) {
    const id = IDENTITY.find((i) => i.property === pointer)
    if (id !== undefined) {
      if (typeof value === 'string' && value !== '') {
        identity[id.key] = value
        answered++
      }
      continue
    }
    if (pointer === '/source/type') continue
    const ep = enginePointer(pointer)
    // `/source` itself (a question raised by an engine's ConfigError) cannot be set by an answer.
    if (ep === undefined || ep === '') continue
    const segs = splitPointer(ep)
    const last = segs[segs.length - 1]
    const parent = `/${segs
      .slice(0, -1)
      .map((s) => s.replace(/~/g, '~0').replace(/\//g, '~1'))
      .join('/')}`.replace(/^\/$/, '')
    const parentSchema = schemaAt(root, parent, config)
    const itemsAreObjects =
      parentSchema?.['type'] === 'array' &&
      typeof parentSchema['items'] === 'object' &&
      parentSchema['items'] !== null &&
      !Array.isArray(parentSchema['items']) &&
      ((parentSchema['items'] as JsonObject)['type'] === 'object' ||
        (parentSchema['items'] as JsonObject)['properties'] !== undefined)
    // `true` at `<array>/<n>` opens item n; `false` is "no more".
    if (isIndex(last) && itemsAreObjects && typeof value === 'boolean') {
      answered++
      if (value) {
        const arr = getAt(config, parent)
        const existing = Array.isArray(arr) ? arr : []
        if (existing[Number(last)] === undefined) setAt(config, ep, {})
      }
      continue
    }
    // `null` at an optional property declines it: the property is left out and the question closes.
    const parentRequired = Array.isArray(parentSchema?.['required'])
      ? (parentSchema['required'] as JsonValue[]).includes(last ?? '')
      : false
    if (value === null && last !== undefined && last !== '-' && !parentRequired) {
      deleteAt(config, ep)
      answered++
      continue
    }
    if (last === '-' && typeof value === 'string') {
      // `/source/fieldMap/-`: a new output name; the map question for it follows. A mapped entry is never overwritten.
      const entry = `${parent}${joinPointer([value])}`
      if (value !== '' && getAt(config, entry) === undefined) setAt(config, entry, null)
      answered++
      continue
    }
    setAt(config, ep, structuredClone(value))
    answered++
  }
  // Secrets are checked on the final config, at every secret field the schema
  // marks (any strategy branch), whatever pointer the answer came in at: only a
  // `${env.NAME}` reference is kept. Anything else may be the secret itself, so it
  // is removed and asked again, never echoed (specs/draft-protocol.md, "The answers file").
  const rejected = invalidSecrets(root, config)
  const open: Question[] = []
  const seen = new Set<string>()
  for (const ep of rejected) {
    deleteAt(config, ep)
    const property = pipelinePointer(ep)
    if (answers[property] !== undefined) answered--
    // Asked again only where the chosen branch admits it; elsewhere removing it is the fix.
    const node = schemaAt(root, ep, config)
    if (node === undefined || kindOf(node, prefill.columns).kind !== 'secret') continue
    if (seen.has(property)) continue
    seen.add(property)
    open.push({
      property,
      message: secretMessage((node['description'] as string | undefined) ?? splitPointer(ep).pop()),
      kind: 'secret',
      required: true,
      group: groupOf(property),
    })
  }
  const push = (q: Question): void => {
    if (seen.has(q.property) || answers[q.property] !== undefined) return
    seen.add(q.property)
    // A secret question never shows a default (it could only be a value) and says which form it takes.
    if (q.kind === 'secret') {
      delete q.default
      q.message = secretMessage(q.message)
    }
    open.push(q)
  }

  for (const id of IDENTITY) {
    if (identity[id.key] !== undefined) continue
    const def = input.identityDefaults?.[id.key]
    push({
      property: id.property,
      message: id.message,
      kind: 'text',
      ...(def === undefined ? {} : { default: def }),
      required: true,
      group: 'identity',
    })
  }
  for (const f of prefill.findings) {
    if (f.confidence >= 1) continue
    const schema = schemaAt(root, f.property, config)
    const { kind, options } = schema === undefined ? rawKind() : kindOf(schema, prefill.columns)
    const property = pipelinePointer(f.property)
    const alternatives = f.alternatives?.map((value) => ({ value }))
    push({
      property,
      message: (schema?.['description'] as string | undefined) ?? `confirm ${f.property}`,
      kind,
      ...(options !== undefined
        ? { options }
        : alternatives !== undefined
          ? { options: alternatives }
          : {}),
      default: f.value,
      confidence: f.confidence,
      required: true,
      group: groupOf(property),
    })
  }
  for (const q of prefill.questions) {
    const schema = schemaAt(root, q.property, config)
    const { kind } = schema === undefined ? rawKind() : kindOf(schema, prefill.columns)
    const property = pipelinePointer(q.property)
    push({
      property,
      message: q.message,
      kind: q.options === undefined ? kind : 'choice',
      ...(q.options === undefined ? {} : { options: q.options.map((value) => ({ value })) }),
      required: q.required ?? true,
      group: groupOf(property),
    })
  }
  // Placeholders from `/fieldMap/-` become map questions.
  const fieldMap = config['fieldMap']
  if (fieldMap !== null && typeof fieldMap === 'object' && !Array.isArray(fieldMap)) {
    for (const [name, v] of Object.entries(fieldMap)) {
      if (v !== null) continue
      const property = pipelinePointer(`/fieldMap/${name.replace(/~/g, '~0').replace(/\//g, '~1')}`)
      push({
        property,
        message: name,
        kind: 'map',
        options: prefill.columns.map((value) => ({ value })),
        required: true,
        group: 'fieldMap',
      })
    }
  }
  for (const q of walkConfig({ manifest, config, columns: prefill.columns, askOptional })) push(q)
  return { engineConfig: config, identity, open, answered }
}

/** Lets a caller drop the `null` placeholders before rendering. */
export function withoutPlaceholders(config: JsonObject): JsonObject {
  const out = structuredClone(config)
  const fm = out['fieldMap']
  if (fm !== null && typeof fm === 'object' && !Array.isArray(fm)) {
    const kept: Record<string, JsonValue> = {}
    for (const [k, v] of Object.entries(fm)) if (v !== null) kept[k] = v
    if (Object.keys(kept).length === 0) delete out['fieldMap']
    else out['fieldMap'] = kept
  }
  return out
}
