import type {
  ConnectorManifest,
  JsonObject,
  JsonSchema,
  JsonValue,
  StrategyDescriptor,
} from '@portara-io/core'

import type { Question, QuestionKind, QuestionOption } from './question.js'

import { getAt, joinPointer, splitPointer } from '../pointer.js'
import { pipelinePointer } from '../render/pointer-map.js'
import { groupOf, secretMessage } from './question.js'

export interface WalkInput {
  manifest: ConnectorManifest
  /** The engine config so far (engine space). */
  config: JsonObject
  /** The sample's column names, for column/columns/map questions. */
  columns: string[]
  /** `--all`: ask optional properties too. */
  askOptional: boolean
}

/** A manifest the walker cannot interpret: named so the manifest suite catches it, not a user. */
export class WalkerError extends Error {
  constructor(manifestId: string, pointer: string, detail: string) {
    super(`manifest ${manifestId}: ${pointer || '/'}: ${detail}`)
    this.name = 'WalkerError'
  }
}

interface Hint {
  ask?: 'secret' | 'column' | 'columns'
}
const hintOf = (s: JsonSchema): Hint => (s['x-portara'] as Hint | undefined) ?? {}
const obj = (v: JsonValue | undefined): JsonObject | undefined =>
  v !== undefined && v !== null && typeof v === 'object' && !Array.isArray(v) ? v : undefined
const list = (v: JsonValue | undefined): JsonValue[] | undefined =>
  Array.isArray(v) ? v : undefined
const str = (v: JsonValue | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined

/** Follow a local `$ref` (`#/$defs/x`) against the root schema. */
export function resolveRef(root: JsonSchema, schema: JsonSchema): JsonSchema {
  const ref = str(schema['$ref'])
  if (ref === undefined) return schema
  if (!ref.startsWith('#/')) throw new Error(`unsupported $ref ${ref}`)
  const target = getAt(root, ref.slice(1))
  const resolved = obj(target)
  if (resolved === undefined) throw new Error(`unresolved $ref ${ref}`)
  const { $ref: _ref, ...rest } = schema
  return { ...resolveRef(root, resolved), ...rest }
}

/** Branches of a strategy node: each a oneOf alternative with `properties.strategy.const`. */
function strategyBranches(
  root: JsonSchema,
  schema: JsonSchema,
): { id: string; schema: JsonSchema }[] | undefined {
  const oneOf = list(schema['oneOf'])
  if (oneOf === undefined || oneOf.length === 0) return undefined
  const out: { id: string; schema: JsonSchema }[] = []
  for (const b of oneOf) {
    const branch = obj(b)
    if (branch === undefined) return undefined
    const resolved = resolveRef(root, branch)
    const id = str(obj(obj(resolved['properties'])?.['strategy'])?.['const'])
    if (id === undefined) return undefined
    out.push({ id, schema: resolved })
  }
  return out
}

/** The schema node at an engine-space pointer, descending through properties, items, additionalProperties and a chosen strategy branch. */
export function schemaAt(
  root: JsonSchema,
  pointer: string,
  config?: JsonObject,
): JsonSchema | undefined {
  let schema: JsonSchema | undefined = resolveRef(root, root)
  let valuePointer = ''
  for (const seg of splitPointer(pointer)) {
    if (schema === undefined) return undefined
    const branches = strategyBranches(root, schema)
    if (branches !== undefined) {
      const chosen =
        config === undefined ? undefined : str(obj(getAt(config, valuePointer))?.['strategy'])
      const branch = branches.find((b) => b.id === chosen) ?? branches[0]
      schema = branch?.schema
      if (schema === undefined) return undefined
    }
    valuePointer = `${valuePointer}/${seg.replace(/~/g, '~0').replace(/\//g, '~1')}`
    const props = obj(schema['properties'])
    const next: JsonValue | undefined =
      props?.[seg] ??
      (/^(0|[1-9][0-9]*|-)$/.test(seg) ? schema['items'] : undefined) ??
      (typeof schema['additionalProperties'] === 'object'
        ? schema['additionalProperties']
        : undefined)
    const nextSchema = obj(next)
    schema = nextSchema === undefined ? undefined : resolveRef(root, nextSchema)
  }
  return schema
}

function catalogFor(
  manifest: ConnectorManifest,
  enginePtr: string,
): StrategyDescriptor[] | undefined {
  const segs = splitPointer(enginePtr)
  const category = segs[segs.length - 1]
  return category === undefined ? undefined : manifest.strategies?.[category]
}

const columnOptions = (columns: string[]): QuestionOption[] => columns.map((value) => ({ value }))

/** The question kind a scalar schema node asks for (the kinds are listed in specs/draft-protocol.md, "Question"). */
export function kindOf(
  schema: JsonSchema,
  columns: string[],
): { kind: QuestionKind; options?: QuestionOption[] } {
  const ask = hintOf(schema).ask
  if (ask === 'secret') return { kind: 'secret' }
  if (ask === 'column') return { kind: 'column', options: columnOptions(columns) }
  if (ask === 'columns') return { kind: 'columns', options: columnOptions(columns) }
  const en = list(schema['enum'])
  if (en !== undefined) return { kind: 'choice', options: en.map((value) => ({ value })) }
  switch (schema['type']) {
    case 'string':
      return { kind: 'text' }
    case 'integer':
    case 'number':
      return { kind: 'number' }
    case 'boolean':
      return { kind: 'boolean' }
    default:
      return { kind: 'raw' }
  }
}

export function walkConfig(input: WalkInput): Question[] {
  const root = input.manifest.configSchema
  const out: Question[] = []
  const seen = new Set<string>()
  const push = (q: Question): void => {
    if (seen.has(q.property)) return
    seen.add(q.property)
    out.push(q)
  }
  const ask = (
    enginePtr: string,
    schema: JsonSchema,
    required: boolean,
    fallbackName: string,
    extra: Partial<Question> = {},
  ): void => {
    const property = pipelinePointer(enginePtr)
    const { kind, options } = kindOf(schema, input.columns)
    const label = str(schema['description']) ?? fallbackName
    push({
      property,
      message: kind === 'secret' ? secretMessage(label) : label,
      kind,
      ...(options === undefined ? {} : { options }),
      required,
      group: groupOf(property),
      ...extra,
    })
  }

  const visit = (
    schemaIn: JsonSchema,
    enginePtr: string,
    value: JsonValue | undefined,
    required: boolean,
    name: string,
  ): void => {
    const schema = resolveRef(root, schemaIn)
    // A constant is settled by the schema itself; a default is applied by the engine.
    if (schema['const'] !== undefined) return
    if (value === undefined && schema['default'] !== undefined) return

    const branches = strategyBranches(root, schema)
    if (branches !== undefined) {
      const chosen = str(obj(value)?.['strategy'])
      const branch = branches.find((b) => b.id === chosen)
      if (branch === undefined) {
        const catalog = catalogFor(input.manifest, enginePtr)
        const options: QuestionOption[] = branches.map((b) => {
          const d = catalog?.find((s) => s.id === b.id)
          return { value: b.id, ...(d === undefined ? {} : { description: d.description }) }
        })
        const property = pipelinePointer(`${enginePtr}/strategy`)
        push({
          property,
          message: str(schema['description']) ?? `${name} strategy`,
          kind: 'choice',
          options,
          required: true,
          group: groupOf(property),
        })
        return
      }
      visitObject(branch.schema, enginePtr, obj(value) ?? {}, name)
      return
    }

    const props = obj(schema['properties'])
    const items = obj(schema['items'])
    if (
      schema['type'] === 'object' ||
      props !== undefined ||
      typeof schema['additionalProperties'] === 'object'
    ) {
      if (name === 'fieldMap') {
        visitFieldMap(schema, enginePtr, obj(value) ?? {}, required)
        return
      }
      if (value === undefined && !required && !input.askOptional) return
      visitObject(schema, enginePtr, obj(value) ?? {}, name)
      return
    }
    if (
      schema['type'] === 'array' &&
      items !== undefined &&
      (obj(items['properties']) !== undefined || items['type'] === 'object')
    ) {
      visitArray(schema, items, enginePtr, list(value), required, name)
      return
    }
    // Scalars and scalar arrays.
    if (value !== undefined) return
    if (!required && !input.askOptional) return
    ask(enginePtr, schema, required, name)
  }

  const visitObject = (
    schema: JsonSchema,
    enginePtr: string,
    value: JsonObject,
    _name: string,
  ): void => {
    const props = obj(schema['properties']) ?? {}
    const required = new Set((list(schema['required']) ?? []).map(String))
    for (const [prop, child] of Object.entries(props)) {
      const childSchema = obj(child)
      if (childSchema === undefined)
        throw new WalkerError(input.manifest.id, enginePtr, `property ${prop} is not a schema`)
      const childPtr = `${enginePtr}${joinPointer([prop])}`
      const childValue = value[prop]
      // `strategy` as a plain string under a catalogued property (e.g. key.strategy).
      if (prop === 'strategy' && childValue === undefined && childSchema['type'] === 'string') {
        const catalog = catalogFor(input.manifest, enginePtr)
        if (catalog !== undefined && (required.has(prop) || input.askOptional)) {
          const property = pipelinePointer(childPtr)
          push({
            property,
            message: str(childSchema['description']) ?? 'strategy',
            kind: 'choice',
            options: catalog.map((s) => ({ value: s.id, description: s.description })),
            required: required.has(prop),
            group: groupOf(property),
          })
          continue
        }
      }
      visit(childSchema, childPtr, childValue, required.has(prop), prop)
    }
  }

  const visitArray = (
    schema: JsonSchema,
    items: JsonSchema,
    enginePtr: string,
    value: JsonValue[] | undefined,
    required: boolean,
    name: string,
  ): void => {
    if (value === undefined) {
      if (!required && !input.askOptional) return
      visitObject(resolveRef(root, items), `${enginePtr}/0`, {}, name)
      return
    }
    for (let i = 0; i < value.length; i++) {
      visitObject(resolveRef(root, items), `${enginePtr}/${i}`, obj(value[i]) ?? {}, name)
    }
    const property = pipelinePointer(`${enginePtr}/${value.length}`)
    const before = out.length
    // Only once the existing items are complete: an open question above belongs to the current item.
    if (out.slice(0, before).some((q) => q.property.startsWith(pipelinePointer(enginePtr) + '/')))
      return
    push({
      property,
      message: `add another ${name} entry?`,
      kind: 'boolean',
      default: false,
      required: false,
      group: groupOf(property),
    })
    void schema
  }

  const visitFieldMap = (
    schema: JsonSchema,
    enginePtr: string,
    value: JsonObject,
    required: boolean,
  ): void => {
    const props = obj(schema['properties']) ?? {}
    const requiredNames = (list(schema['required']) ?? []).map(String)
    const names = [
      ...requiredNames,
      ...Object.keys(props).filter((n) => !requiredNames.includes(n)),
    ]
    if (!required && !input.askOptional && Object.keys(value).length === 0) return
    for (const output of names) {
      if (value[output] !== undefined) continue
      const isRequired = requiredNames.includes(output)
      if (!isRequired && !input.askOptional) continue
      const property = pipelinePointer(`${enginePtr}${joinPointer([output])}`)
      push({
        property,
        message: str(obj(props[output])?.['description']) ?? output,
        kind: 'map',
        options: columnOptions(input.columns),
        required: isRequired,
        group: groupOf(property),
      })
    }
    const more = pipelinePointer(`${enginePtr}/-`)
    // `anyOf: [{ required: [a] }, { required: [b] }, …]`: while none is mapped, `/-` asks which one.
    const alternatives = (list(schema['anyOf']) ?? [])
      .map((alt) => list(obj(alt)?.['required'])?.map(String))
      .filter((r): r is string[] => r !== undefined && r.length > 0)
    if (
      alternatives.length > 0 &&
      !alternatives.some((names) => names.every((n) => value[n] !== undefined))
    ) {
      const names = [...new Set(alternatives.flat())]
      push({
        property: more,
        message: `map at least one of ${names.join(' / ')}: which?`,
        kind: 'choice',
        options: names.map((v) => ({ value: v })),
        required: true,
        group: groupOf(more),
      })
      return
    }
    push({
      property: more,
      message: 'another output field to map (empty to stop)',
      kind: 'text',
      required: false,
      group: groupOf(more),
    })
  }

  visitObject(resolveRef(root, root), '', input.config, '')
  return out
}
