/** A fixed value in a field map: text, a number or a boolean. */
export type Scalar = string | number | boolean

interface Modifiers {
  /** A null result rejects the row. */
  required?: boolean
}

/**
 * One field-map expression: a column name, or an object with exactly one
 * operation (the manifest's `fieldMap` schema lists them).
 * Inside every operation a bare string is a column name, never literal text.
 */
export type Expression =
  | string
  | (Modifiers & { from: string | string[]; optional?: boolean })
  | (Modifiers & { const: Scalar })
  | (Modifiers & {
      negate: Expression
      when?: Expression
      negative?: Scalar[]
      positive?: Scalar[]
    })
  | (Modifiers & { concat: Expression[]; separator?: string })
  | (Modifiers & { lookup: Expression; table: Record<string, Scalar>; default?: Scalar })
  | (Modifiers & { capture: Expression; pattern: string; group?: number })
  | (Modifiers & { first: Expression[] })

/** Output field name (a dot builds a nested object) → how to build it. */
export type FieldMap = Record<string, Expression>
