import type { JsonObject, JsonValue } from './json.js'

/** What `portara detect` is sure of: a proposed value at a JSON pointer into the engine config. */
export interface DetectionFinding {
  /** JSON pointer into the proposed config, e.g. `/options/delimiter`. */
  property: string
  value: JsonValue
  /** 1 = settled; lower = a proposal the user should confirm. */
  confidence: number
  alternatives?: JsonValue[]
}

/** What detection could not decide. */
export interface DetectionQuestion {
  property: string
  message: string
  options?: JsonValue[]
}

export type DetectedType = 'csv' | 'xlsx' | 'json' | 'flr' | 'xml' | 'pdf'

/** The result of `detectFileConfig()`: a source block minus `id`, with findings, questions and the column names. Never a cell value. */
export interface Detection {
  type: DetectedType
  config: JsonObject
  findings: DetectionFinding[]
  questions: DetectionQuestion[]
  /** The column (field) names the reader would produce, in order. Structure, not values. */
  columns: string[]
}
