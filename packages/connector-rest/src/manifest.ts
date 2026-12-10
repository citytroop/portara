import type { ConnectorManifest, JsonSchema, StrategyDescriptor } from '@portara-io/core'

import { createRequire } from 'node:module'

const pkg = createRequire(import.meta.url)('../package.json') as { version: string }

const duration: JsonSchema = {
  type: 'string',
  pattern: '^[0-9]+(ms|s|m|h|d)$',
  description: 'Duration string: an integer followed by ms, s, m, h, or d — e.g. 12h, 30m, 500ms.',
}

const auth: StrategyDescriptor[] = [
  {
    id: 'none',
    description: 'No authentication.',
    paramsSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    id: 'api-key',
    description: 'Static API key sent as a header or query parameter.',
    paramsSchema: {
      type: 'object',
      required: ['in', 'name', 'value'],
      additionalProperties: false,
      properties: {
        in: { enum: ['header', 'query'], description: 'Where the key is sent.' },
        name: { type: 'string', minLength: 1, description: 'Header or query parameter name.' },
        value: {
          type: 'string',
          minLength: 1,
          description: 'Use ${env.NAME}; never commit the value.',
          'x-portara': { ask: 'secret' },
        },
      },
    },
  },
  {
    id: 'bearer',
    description: 'Static bearer token in the Authorization header.',
    paramsSchema: {
      type: 'object',
      required: ['token'],
      additionalProperties: false,
      properties: {
        token: {
          type: 'string',
          minLength: 1,
          description: 'Static bearer token. Use ${env.NAME}; never commit the value.',
          'x-portara': { ask: 'secret' },
        },
      },
    },
  },
  {
    id: 'signed-bearer',
    description:
      'Bearer API key plus an Ed25519 signature of timestamp + METHOD + path + query + body. Sends Authorization: Bearer <token>, X-Timestamp and X-Signature (base64); header names are overridable.',
    paramsSchema: {
      type: 'object',
      required: ['token'],
      additionalProperties: false,
      properties: {
        token: {
          type: 'string',
          minLength: 1,
          description: 'API key sent as the bearer token. Use ${env.NAME}; never commit the value.',
          'x-portara': { ask: 'secret' },
        },
        privateKeyPath: {
          type: 'string',
          description: 'Unencrypted Ed25519 PEM file path (preferred).',
        },
        privateKey: {
          type: 'string',
          description: 'Unencrypted Ed25519 PEM text via ${env.KEY}.',
          'x-portara': { ask: 'secret' },
        },
        timestampHeader: { type: 'string', description: 'Default "X-Timestamp".' },
        signatureHeader: { type: 'string', description: 'Default "X-Signature".' },
      },
      oneOf: [{ required: ['privateKeyPath'] }, { required: ['privateKey'] }],
    },
  },
  {
    id: 'oauth2-client-credentials',
    description:
      'OAuth 2.0 client-credentials grant; the access token is fetched once and refreshed before expiry.',
    paramsSchema: {
      type: 'object',
      required: ['tokenUrl', 'clientId', 'clientSecret'],
      additionalProperties: false,
      properties: {
        tokenUrl: { type: 'string', format: 'uri', description: 'Token endpoint URL.' },
        clientId: { type: 'string', description: 'OAuth client id.' },
        clientSecret: {
          type: 'string',
          description: 'OAuth client secret. Use ${env.NAME}; never commit the value.',
          'x-portara': { ask: 'secret' },
        },
        scope: { type: 'string', description: 'Space-separated OAuth scopes to request.' },
        audience: {
          type: 'string',
          description: 'OAuth audience parameter, if the authorization server requires one.',
        },
        credentials: {
          enum: ['basic', 'body'],
          description:
            "'basic': client_id/client_secret sent as HTTP Basic auth (default). 'body': sent in the form body.",
        },
      },
    },
  },
  {
    id: 'jwt-rs256',
    description:
      'Self-signed RS256 JWT bearer: iss/aud/iat/exp claims signed with your private key.',
    paramsSchema: {
      type: 'object',
      required: ['issuer', 'audience'],
      additionalProperties: false,
      properties: {
        privateKeyPath: { type: 'string', description: 'PEM file path (preferred).' },
        privateKey: {
          type: 'string',
          description: 'PEM text via ${env.KEY}.',
          'x-portara': { ask: 'secret' },
        },
        keyId: { type: 'string', description: 'JWT header kid.' },
        issuer: { type: 'string', description: 'JWT iss claim.' },
        audience: { type: 'string', description: 'JWT aud claim.' },
        ttlSeconds: { type: 'integer', minimum: 60, maximum: 86400, description: 'Default 3600.' },
        claims: { type: 'object', description: 'Extra JWT claims.' },
      },
      oneOf: [{ required: ['privateKeyPath'] }, { required: ['privateKey'] }],
    },
  },
]

const pagination: StrategyDescriptor[] = [
  {
    id: 'none',
    description: 'Single request per stream.',
    paramsSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    id: 'page',
    description: 'Page-number parameter; stops when a page returns fewer than `size` records.',
    paramsSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        param: { type: 'string', description: 'Default "page".' },
        sizeParam: {
          type: 'string',
          description:
            'Default "per_page". Empty string: send no page-size parameter at all, for an API that has none (OBIE v1); `size` then only decides when a page counts as short.',
        },
        size: { type: 'integer', minimum: 1, description: 'Default 100.' },
        start: { type: 'integer', minimum: 0, description: 'Default 1.' },
        totalPagesPath: {
          type: 'string',
          description:
            'JSONPath to a total-pages number, e.g. $.meta.totalPages. Required when `stopAt` is "total-pages", and it must resolve on every page to a non-negative integer (a stringified integer such as "2" is accepted); anything else fails the read rather than falling back to short-page paging.',
        },
        stopAt: {
          enum: ['short-page', 'total-pages'],
          description:
            "'short-page': stop when a page returns fewer than `size` records (default). 'total-pages': stop using `totalPagesPath`, which must then be set and resolve to an integer on every page — a missing or non-numeric total fails the read.",
        },
      },
    },
  },
  {
    id: 'offset',
    description: 'Offset/limit parameters; stops when a page returns fewer than `size` records.',
    paramsSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        param: { type: 'string', description: 'Default "offset".' },
        sizeParam: { type: 'string', description: 'Default "limit".' },
        size: { type: 'integer', minimum: 1, description: 'Default 100.' },
      },
    },
  },
  {
    id: 'cursor',
    description:
      'Opaque token read from the response body (JSONPath) and sent as a query parameter; stops when absent.',
    paramsSchema: {
      type: 'object',
      required: ['tokenPath', 'param'],
      additionalProperties: false,
      properties: {
        tokenPath: { type: 'string', description: 'e.g. $.next_cursor' },
        param: { type: 'string', description: 'Query parameter the cursor token is sent as.' },
      },
    },
  },
  {
    id: 'continuation-key',
    description:
      'An opaque `continuation_key` read from the response body and sent back as a query parameter.',
    paramsSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        tokenPath: { type: 'string', description: 'Default "$.continuation_key".' },
        param: { type: 'string', description: 'Default "continuation_key".' },
      },
    },
  },
  {
    id: 'last-record',
    description:
      'When a page is full, the next request sets `param` (e.g. `to`) to a field of the last record (e.g. its created_at).',
    paramsSchema: {
      type: 'object',
      required: ['fieldPath', 'param', 'sizeParam', 'size'],
      additionalProperties: false,
      properties: {
        fieldPath: {
          type: 'string',
          description: 'JSONPath evaluated against the last record, e.g. $.created_at',
        },
        param: {
          type: 'string',
          description:
            "Query parameter set to the last record's field value on the next request, e.g. `to`.",
        },
        sizeParam: { type: 'string', description: 'Page-size query parameter.' },
        size: {
          type: 'integer',
          minimum: 1,
          maximum: 1000,
          description: 'Page size; a full page (this many records) triggers another request.',
        },
      },
    },
  },
]

/** `{ strategy: <id>, ...params }` as a oneOf over the catalog. */
function strategyUnion(catalog: StrategyDescriptor[]): JsonSchema {
  return {
    type: 'object',
    required: ['strategy'],
    oneOf: catalog.map((s) => {
      const p = s.paramsSchema as {
        properties?: Record<string, JsonSchema>
        required?: string[]
        oneOf?: JsonSchema[]
      }
      return {
        type: 'object',
        additionalProperties: false,
        required: ['strategy', ...(p.required ?? [])],
        properties: { strategy: { const: s.id }, ...(p.properties ?? {}) },
        ...(p.oneOf ? { oneOf: p.oneOf } : {}),
      }
    }),
  }
}

export const configSchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  required: ['baseUrl', 'streams'],
  additionalProperties: false,
  properties: {
    baseUrl: {
      type: 'string',
      format: 'uri',
      description: 'Prefix for every stream request path.',
    },
    auth: { ...strategyUnion(auth), description: 'Auth strategy; default none.' },
    pagination: { ...strategyUnion(pagination), description: 'Pagination strategy; default none.' },
    cache: {
      type: 'object',
      additionalProperties: false,
      description: 'Disk cache for raw responses.',
      properties: {
        mode: {
          enum: ['read-through', 'replay', 'record', 'off'],
          default: 'read-through',
          description:
            'read-through: serve from disk when fresh; replay: never touch the network; record: always fetch and write; off.',
        },
        ttl: { ...duration, default: '12h' },
      },
    },
    rateLimit: {
      type: 'object',
      additionalProperties: false,
      description: 'Caps on outbound request rate for this connector.',
      properties: {
        maxCallsPerDay: {
          type: 'integer',
          minimum: 1,
          description:
            'Per stream (e.g. one per account when a profile plans one stream per account), per UTC day, persisted across runs.',
        },
        minIntervalMs: {
          type: 'integer',
          minimum: 0,
          default: 0,
          description: 'Minimum milliseconds between consecutive requests.',
        },
      },
    },
    retry: {
      type: 'object',
      additionalProperties: false,
      description: 'Retry policy for failed requests, with exponential backoff.',
      properties: {
        maxAttempts: {
          type: 'integer',
          minimum: 1,
          default: 5,
          description: 'Maximum number of attempts before giving up.',
        },
        baseDelayMs: {
          type: 'integer',
          minimum: 0,
          default: 500,
          description: 'Initial backoff delay in milliseconds.',
        },
        maxDelayMs: {
          type: 'integer',
          minimum: 0,
          default: 30000,
          description: 'Upper bound on the backoff delay in milliseconds.',
        },
      },
    },
    incremental: {
      type: 'object',
      additionalProperties: false,
      description: 'Folded in from the pipeline incremental: block.',
      properties: {
        cursorField: {
          type: 'string',
          description: 'Field to read the cursor value from; may be overridden per stream.',
          'x-portara': { ask: 'column' },
        },
        overlap: {
          ...duration,
          description:
            'How far before the last cursor a resume re-reads, e.g. 1h. Default 1 day for a stream with a cursor field: the batch cursor is the running maximum of that field, so an API that does not return rows in cursor order needs the overlap to get the rows below it back. Set 0s only when the source is ordered by the cursor field.',
        },
        overlapDays: {
          type: 'integer',
          minimum: 0,
          description:
            'Whole days to re-read before the last cursor, as an alternative to `overlap`. Default 1 for a stream with a cursor field.',
        },
        start: {
          type: 'string',
          minLength: 1,
          description:
            'First window start when there is no cursor yet, or for every read when `portara extract --since` is given: an ISO date or date-time.',
        },
        overlapRows: {
          type: 'integer',
          minimum: 0,
          description:
            'Extra rows to re-read before the last cursor, as an alternative to `overlap`.',
        },
      },
    },
    key: {
      type: 'object',
      additionalProperties: false,
      description: 'Folded in from the pipeline key: block.',
      properties: {
        fields: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          description: 'Natural key field names, used instead of a content hash.',
        },
        strategy: {
          type: 'string',
          description: "Key strategy name, when neither `fields` nor the engine's default applies.",
        },
      },
    },
    streams: {
      type: 'array',
      minItems: 1,
      description: 'The streams this engine extracts, one HTTP request shape each.',
      items: {
        type: 'object',
        required: ['name', 'request'],
        additionalProperties: false,
        properties: {
          name: {
            type: 'string',
            pattern: '^[a-z0-9][a-z0-9._-]*$',
            description: 'Stream name, used in `type: rest` pipeline configs and NDJSON streamId.',
          },
          request: {
            type: 'object',
            required: ['path'],
            additionalProperties: false,
            description: 'The HTTP request that reads this stream.',
            properties: {
              method: {
                enum: ['GET', 'POST'],
                default: 'GET',
                description: 'HTTP method. Default GET.',
              },
              path: { type: 'string', description: 'Request path appended to `baseUrl`.' },
              query: {
                type: 'object',
                additionalProperties: {
                  anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
                },
                description:
                  'Values may use {{ window.from }}, {{ window.to }}, {{ window.today }}; an array repeats the parameter (state=a&state=b).',
              },
              headers: {
                type: 'object',
                additionalProperties: { type: 'string' },
                description: 'Static request headers.',
              },
              body: { description: 'JSON body, sent as application/json.' },
              form: {
                type: 'object',
                additionalProperties: { type: 'string' },
                description: 'Form-encoded body.',
              },
            },
          },
          records: { type: 'string', default: '$', description: 'JSONPath to the record array.' },
          keyFields: {
            type: 'array',
            items: { type: 'string' },
            minItems: 1,
            description:
              'Declared natural key field names for this stream; omit to use a content hash key.',
            'x-portara': { ask: 'columns' },
          },
          cursorField: {
            type: 'string',
            description: 'Overrides incremental.cursorField for this stream.',
            'x-portara': { ask: 'column' },
          },
          window: {
            type: 'object',
            additionalProperties: false,
            description:
              'Incremental window bounds available to `{{ window.* }}` template expressions.',
            properties: {
              start: {
                type: 'string',
                description:
                  'First `window.from` when there is no cursor yet (ISO date or date-time).',
              },
              format: {
                enum: ['date', 'date-time'],
                default: 'date',
                description: 'How `{{ window.from }}` renders. Default `date` (YYYY-MM-DD).',
              },
              zone: {
                enum: ['utc', 'none'],
                default: 'utc',
                description:
                  "Zone suffix of rendered date-times: 'utc' appends Z (default); 'none' omits it (2026-09-24T23:59:59), for APIs that reject a zone.",
              },
            },
          },
          retainRaw: {
            type: 'boolean',
            default: false,
            description: 'Retain the raw record in meta.raw. Default false.',
          },
        },
      },
    },
  },
}

export const manifest: ConnectorManifest = {
  manifestVersion: 1,
  id: 'rest',
  kind: 'source',
  interface: 'api',
  displayName: 'Generic REST API',
  version: pkg.version,
  description:
    'Extracts records from JSON REST endpoints with declarative auth, pagination, windows and keys. Raw responses are cached on disk.',
  configSchema,
  capabilities: {
    incremental: true,
    cursorKinds: ['timestamp', 'none'],
    declaredSchema: false,
    rawResponseCache: true,
  },
  strategies: { auth, pagination },
  examples: [
    {
      title: 'Paged JSON API with a bearer token and an updated_at cursor',
      config: {
        baseUrl: 'https://api.example.com',
        auth: { strategy: 'bearer', token: '${env.API_TOKEN}' },
        pagination: { strategy: 'page', param: 'page', sizeParam: 'per_page', size: 100 },
        incremental: { cursorField: 'updated_at', overlap: '1h' },
        streams: [
          {
            name: 'customers',
            request: { path: '/customers', query: { updated_since: '{{ window.from }}' } },
            records: '$.data[*]',
            keyFields: ['id'],
            window: { start: '2026-01-01', format: 'date-time' },
          },
        ],
      },
    },
  ],
}
