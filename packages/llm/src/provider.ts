import type { JsonSchema } from '@portara-io/core'

import type { Usage } from './ledger.js'
import type { SentRecord } from './prompt.js'
import type { RawAnswer } from './schema.js'

export interface ClassifyRequest {
  model: string
  system: string
  user: string
  schema: JsonSchema
  items: SentRecord[]
}

export interface ClassifyResponse {
  answers: RawAnswer[]
  usage: Usage
  /** stop_reason was max_tokens: items without an answer were cut, not forgotten */
  truncated: boolean
}

export interface ClassifyProvider {
  readonly kind: 'anthropic' | 'fixture' | 'scripted'
  classify(req: ClassifyRequest): Promise<ClassifyResponse>
}
