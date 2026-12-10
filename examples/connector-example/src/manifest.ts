import type { ConnectorManifest, JsonSchema } from '@portara-io/core'

import { createRequire } from 'node:module'

// `../package.json` resolves from `src/manifest.ts` and from the bundled
// `dist/index.js` alike: both sit one folder below the package root.
const { version } = createRequire(import.meta.url)('../package.json') as { version: string }

const duration: JsonSchema = {
  type: 'string',
  pattern: '^[0-9]+(ms|s|m|h|d)$',
  description: 'Duration string: an integer followed by ms, s, m, h, or d, e.g. 12h, 30m, 500ms.',
}

/** JSON Schema of the `type: bookshelf` YAML block. `portara validate` checks a pipeline against it. */
export const configSchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  required: ['token'],
  additionalProperties: false,
  properties: {
    token: {
      type: 'string',
      minLength: 1,
      description:
        'Bookshelf API token, sent as the bearer token. Use ${env.NAME}; never commit the value.',
      'x-portara': { ask: 'secret' },
    },
    baseUrl: {
      type: 'string',
      format: 'uri',
      description: 'Root of the API. Default https://api.bookshelf.example/v1.',
    },
    pageSize: {
      type: 'integer',
      minimum: 1,
      maximum: 200,
      description: 'Books per request. Default 100; the API allows at most 200.',
    },
    retainRaw: {
      type: 'boolean',
      description: "Keep the API's own record in meta.raw of every row. Default false.",
    },
    cache: {
      type: 'object',
      additionalProperties: false,
      description: 'Disk cache for raw responses, under <work-dir>/cache/<source id>/.',
      properties: {
        mode: {
          enum: ['read-through', 'replay', 'record', 'off'],
          description:
            'read-through (default): serve from disk when fresh; replay: never touch the network; record: always fetch and write; off.',
        },
        ttl: { ...duration, description: `How long a cached response stays fresh. Default 12h.` },
      },
    },
    incremental: {
      type: 'object',
      additionalProperties: false,
      description:
        "The pipeline's top-level incremental: block. The cursor field is always updatedAt.",
      properties: {
        start: {
          type: 'string',
          minLength: 1,
          description:
            'First updated_since when there is no cursor yet: an ISO date or date-time. Default: none, the whole catalogue is read.',
        },
        overlap: {
          ...duration,
          description: 'How far before the last cursor a resume re-reads. Default 1h.',
        },
      },
    },
  },
}

export const manifest: ConnectorManifest = {
  manifestVersion: 1,
  id: 'bookshelf',
  kind: 'source',
  displayName: 'Bookshelf API (example)',
  version,
  description:
    'Reference connector for a fictional API: the books of a Bookshelf catalogue, read page by page and incrementally by updatedAt. A profile on the generic REST engine.',
  interface: 'api',
  configSchema,
  capabilities: {
    incremental: true,
    cursorKinds: ['timestamp', 'none'],
    declaredSchema: false,
    rawResponseCache: true,
  },
  examples: [
    {
      title: 'Every book changed since the start of 2026, 100 per request',
      config: {
        token: '${env.BOOKSHELF_TOKEN}',
        pageSize: 100,
        incremental: { start: '2026-01-01', overlap: '1h' },
      },
    },
  ],
}
