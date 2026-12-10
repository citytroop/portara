import type { ConnectorManifest, JsonSchema } from '@portara-io/core'

import { packageVersion } from '../version.js'

const configSchema: JsonSchema = {
  type: 'object',
  required: ['path'],
  additionalProperties: false,
  properties: {
    path: {
      type: 'string',
      minLength: 1,
      description: 'Output file; parent directories are created.',
    },
  },
}

const NOTE =
  'merge upserts by _portara_key and replace swaps the file in atomically on commit; append does not detect duplicate keys, use merge.'

const make = (
  id: 'ndjson' | 'csv' | 'json',
  displayName: string,
  description: string,
  writeModes: ('append' | 'merge' | 'replace')[],
  path: string,
): ConnectorManifest => ({
  manifestVersion: 1,
  id,
  kind: 'destination',
  displayName,
  version: packageVersion,
  description: `${description} ${NOTE}`,
  interface: 'file',
  configSchema,
  capabilities: {
    incremental: false,
    cursorKinds: [],
    declaredSchema: false,
    merge: true,
    managedDdl: false,
    writeModes,
  },
  examples: [{ title: `Write the stream to ${path}`, config: { path } }],
})

export const ndjsonManifest = make(
  'ndjson',
  'NDJSON file',
  'One canonical JSON object per line: _portara_key first in the row, then the payload.',
  ['append', 'merge', 'replace'],
  './out/customers.ndjson',
)
export const csvManifest = make(
  'csv',
  'CSV file',
  'A header line (_portara_key, then the schema columns) and one line per row; nested values are JSON text.',
  ['append', 'merge', 'replace'],
  './out/customers.csv',
)
export const jsonManifest = make(
  'json',
  'JSON file',
  'One pretty-printed JSON array of rows. No append: the array is rewritten whole.',
  ['merge', 'replace'],
  './out/customers.json',
)
