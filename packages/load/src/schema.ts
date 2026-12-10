import {
  columnKindOf,
  columnSchemaOf,
  KEY_COLUMN,
  type ColumnKind,
  type JsonObject,
  type JsonSchema,
  type JsonValue,
} from '@portara-io/core'

export interface EffectiveColumn {
  name: string
  kind: ColumnKind
}
export interface EffectiveSchema {
  columns: EffectiveColumn[]
}

export class SchemaConflictError extends Error {
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(message)
    this.name = 'SchemaConflictError'
  }
}

/** The tighter of Postgres (63) and MySQL (64) identifier limits. */
const MAX_NAME_LENGTH = 63

function kindOfValue(v: JsonValue): ColumnKind | undefined {
  if (v === null || v === undefined) return undefined
  if (typeof v === 'boolean') return 'boolean'
  if (typeof v === 'number') return Number.isSafeInteger(v) ? 'integer' : 'number'
  if (typeof v === 'string') return 'string'
  return 'json'
}

function widenKind(field: string, a: ColumnKind, b: ColumnKind): ColumnKind {
  if (a === b) return a
  if (a === 'json' || b === 'json') {
    throw new SchemaConflictError(
      field,
      `field "${field}" is a scalar in some rows and an object/array in others; fix it with a transform`,
    )
  }
  if ((a === 'integer' && b === 'number') || (a === 'number' && b === 'integer')) return 'number'
  return 'string'
}

/** Streaming pass-1 observer: one instance per load, observe() every payload, then finish(). */
export class SchemaBuilder {
  /** First-seen order; `undefined` kind means only nulls were observed so far. */
  private readonly kinds = new Map<string, ColumnKind | undefined>()

  observe(payload: JsonObject): void {
    for (const [name, value] of Object.entries(payload)) {
      const seen = kindOfValue(value)
      if (!this.kinds.has(name)) {
        this.kinds.set(name, seen)
        continue
      }
      const prev = this.kinds.get(name)
      if (seen === undefined) continue
      this.kinds.set(name, prev === undefined ? seen : widenKind(name, prev, seen))
    }
  }

  /** Merge in the header's declared schema (its `format: date-time` wins); validate names. */
  finish(headerSchema?: JsonSchema): EffectiveSchema {
    const raw = (headerSchema as { properties?: object } | undefined)?.properties
    const props = new Map<string, JsonSchema>(
      raw === undefined ? [] : (Object.entries(raw) as [string, JsonSchema][]),
    )
    const columns: EffectiveColumn[] = []
    for (const [name, observed] of this.kinds) {
      const prop = props.get(name)
      const declared = prop !== undefined ? columnKindOf(prop) : undefined
      let kind: ColumnKind
      if (observed === undefined) kind = declared ?? 'string'
      else if (observed === 'string' && declared === 'timestamp') kind = 'timestamp'
      else kind = observed
      columns.push({ name, kind })
    }
    for (const name of [...props.keys()].sort()) {
      if (!this.kinds.has(name))
        columns.push({ name, kind: columnKindOf(props.get(name) as JsonSchema) })
    }
    validateNames(columns)
    return { columns }
  }
}

function validateNames(columns: EffectiveColumn[]): void {
  const lowered = new Map<string, string>()
  for (const { name } of columns) {
    if (name === '') throw new SchemaConflictError(name, 'a field has an empty name')
    if (name.length > MAX_NAME_LENGTH) {
      throw new SchemaConflictError(
        name,
        `field "${name}" is longer than ${MAX_NAME_LENGTH} characters; rename it with a transform`,
      )
    }
    const lower = name.toLowerCase()
    if (lower === KEY_COLUMN) {
      throw new SchemaConflictError(
        name,
        `field "${name}" collides with the reserved column ${KEY_COLUMN}`,
      )
    }
    const other = lowered.get(lower)
    if (other !== undefined) {
      throw new SchemaConflictError(
        name,
        `fields "${other}" and "${name}" differ only by case and would collide as columns; rename one with a transform`,
      )
    }
    lowered.set(lower, name)
  }
}

/** What diff()/prepare() receive: { type:'object', properties: { [col]: columnSchemaOf(kind) } }. */
export function toJsonSchema(schema: EffectiveSchema): JsonSchema {
  return {
    type: 'object',
    properties: Object.fromEntries(schema.columns.map((c) => [c.name, columnSchemaOf(c.kind)])),
  }
}
