/** JSON value types. Everything that crosses an engine boundary is JSON-serializable. */
export type JsonPrimitive = string | number | boolean | null
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue }
// Recursive JSON object; an index-signature interface is the form TS resolves without
// a circular-alias error, hence the rule exception.
// eslint-disable-next-line @typescript-eslint/consistent-indexed-object-style
export interface JsonObject {
  [key: string]: JsonValue
}
export type JsonArray = JsonValue[]

/** A JSON Schema document (draft 2020-12). Kept loose on purpose; ajv validates it. */
export type JsonSchema = JsonObject
