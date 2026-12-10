import type { ConnectorManifest, JsonObject, JsonSchema, JsonValue } from '@portara-io/core'

import { resolveRef } from '../interview/walker.js'

const obj = (v: JsonValue | undefined): JsonObject | undefined =>
  v !== undefined && v !== null && typeof v === 'object' && !Array.isArray(v) ? v : undefined

/** Values equal to the schema's `default` are not written: the engine applies them, the recipe stays short. */
export function stripDefaults(
  value: JsonValue,
  schemaIn: JsonSchema | undefined,
  root: JsonSchema,
): JsonValue {
  if (schemaIn === undefined) return value
  const schema = resolveRef(root, schemaIn)
  const o = obj(value)
  if (o !== undefined) {
    const props = obj(schema['properties']) ?? {}
    const out: JsonObject = {}
    for (const [k, v] of Object.entries(o)) {
      const ps = obj(props[k])
      // Strategy nodes: the chosen branch's properties.
      const branch = (schema['oneOf'] as JsonSchema[] | undefined)
        ?.map((b) => resolveRef(root, b))
        .find((b) => obj(obj(b['properties'])?.['strategy'])?.['const'] === o['strategy'])
      const effective =
        ps ??
        obj(obj(branch?.['properties'])?.[k]) ??
        (typeof schema['additionalProperties'] === 'object'
          ? (schema['additionalProperties'] as JsonSchema)
          : undefined)
      if (
        effective !== undefined &&
        effective['default'] !== undefined &&
        JSON.stringify(resolveRef(root, effective)['default']) === JSON.stringify(v)
      )
        continue
      out[k] = stripDefaults(v, effective, root)
    }
    return out
  }
  if (Array.isArray(value)) {
    const items = obj(schema['items'])
    return value.map((v) => stripDefaults(v, items, root))
  }
  return value
}

/**
 * The exact inverse of `sourceEngineConfig()`: `key` and `incremental` go to
 * the pipeline root, `schema` too when the manifest declares it, the rest
 * stays in `source:` after `id` and `type`.
 */
export function renderPipeline(
  engineConfig: JsonObject,
  manifest: ConnectorManifest,
  meta: { pipeline?: string; sourceId?: string },
): JsonObject {
  const root = manifest.configSchema
  const stripped = obj(stripDefaults(engineConfig, root, root)) ?? {}
  const declaresSchema = obj(root['properties'])?.['schema'] !== undefined
  const { key, incremental, schema, ...rest } = stripped
  const source: JsonObject = {
    ...(meta.sourceId === undefined ? {} : { id: meta.sourceId }),
    type: manifest.id,
  }
  // Schema order, so the YAML reads like the manifest.
  const order = Object.keys(obj(root['properties']) ?? {})
  for (const k of [
    ...order.filter((k) => k in rest),
    ...Object.keys(rest).filter((k) => !order.includes(k)),
  ]) {
    if (!declaresSchema && k === 'schema') continue
    source[k] = rest[k] as JsonValue
  }
  if (!declaresSchema && schema !== undefined) source['schema'] = schema
  const doc: JsonObject = {
    version: 1,
    ...(meta.pipeline === undefined ? {} : { pipeline: meta.pipeline }),
    source,
  }
  if (declaresSchema && schema !== undefined) doc['schema'] = schema
  if (key !== undefined) doc['key'] = key
  if (incremental !== undefined) doc['incremental'] = incremental
  return doc
}
