import type { JsonConfig } from '../../src/config.js'

export interface JsonCase {
  name: string
  file: string
  config: Omit<JsonConfig, 'path'>
  error?: { name: string }
}

export const jsonCases: JsonCase[] = [
  {
    name: '23-nested-path',
    file: '{"data":{"items":[{"id":1,"amt":"1.50"},{"id":2,"amt":"2"}]}}',
    config: {
      options: { records: 'data.items' },
      fields: { amt: { type: 'decimal' } },
      key: { fields: ['id'] },
    },
  },
  {
    name: '24-ndjson-blank-lines',
    file: '{"a":1}\n\n{"a":2}\n\n',
    config: { options: { lines: true } },
  },
  { name: 'json-empty-array', file: '[]', config: {} },
  { name: 'json-root-object', file: '{"a":1}', config: {}, error: { name: 'FileParseError' } },
]
