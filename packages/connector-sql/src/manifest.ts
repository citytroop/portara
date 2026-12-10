import type { ConnectorManifest, JsonSchema } from '@portara-io/core'

const configSchema = (dsn: string): JsonSchema => ({
  type: 'object',
  required: ['connection', 'table'],
  additionalProperties: false,
  properties: {
    connection: {
      type: 'string',
      description: `DSN, e.g. ${dsn}.${dsn.startsWith('mysql') ? ' Query parameters are rejected (not mapped to the driver).' : ''}`,
      'x-portara': { ask: 'secret' },
    },
    table: {
      type: 'string',
      description: 'Target table, optionally schema-qualified: public.transactions',
    },
  },
})

const capabilities: ConnectorManifest['capabilities'] = {
  incremental: false,
  cursorKinds: [],
  declaredSchema: false,
  merge: true,
  managedDdl: true,
  writeModes: ['append', 'merge', 'replace'],
}

export const postgresManifest: ConnectorManifest = {
  manifestVersion: 1,
  id: 'postgres',
  kind: 'destination',
  displayName: 'PostgreSQL',
  version: '0.0.0',
  description: 'Loads clean rows into a PostgreSQL table, creating and widening columns as needed.',
  interface: 'database',
  configSchema: configSchema('postgres://user:pass@host:5432/db'),
  capabilities,
  examples: [
    {
      title: 'Merge into a schema-qualified table',
      config: { connection: '${env.PG_URL}', table: 'public.transactions' },
    },
  ],
}

export const mysqlManifest: ConnectorManifest = {
  manifestVersion: 1,
  id: 'mysql',
  kind: 'destination',
  displayName: 'MySQL',
  version: '0.0.0',
  description: 'Loads clean rows into a MySQL table, creating and widening columns as needed.',
  interface: 'database',
  configSchema: configSchema('mysql://user:pass@host:3306/db'),
  capabilities,
  examples: [
    {
      title: 'Load into a table',
      config: { connection: '${env.MYSQL_URL}', table: 'transactions' },
    },
  ],
}

const duration: JsonSchema = {
  type: 'string',
  pattern: '^[0-9]+(ms|s|m|h|d)$',
  description: 'Duration string: an integer followed by ms, s, m, h, or d — e.g. 12h, 30m, 500ms.',
}

const sourceConfigSchema = (dsn: string): JsonSchema => ({
  type: 'object',
  required: ['connection'],
  additionalProperties: false,
  // A source reads a table or a query, never both; a query names its stream. orderBy is
  // query-only: a table is ordered by its cursor column and primary key.
  oneOf: [
    { required: ['table'], not: { anyOf: [{ required: ['query'] }, { required: ['orderBy'] }] } },
    { required: ['query', 'stream'], not: { required: ['table'] } },
  ],
  properties: {
    connection: {
      type: 'string',
      description: `DSN, e.g. ${dsn}.${dsn.startsWith('mysql') ? ' Query parameters are rejected (not mapped to the driver).' : ''}`,
      'x-portara': { ask: 'secret' },
    },
    schema: {
      type: 'string',
      minLength: 1,
      description:
        'Schema (postgres) or database (mysql) holding `table`, when not in the DSN default.',
    },
    table: {
      type: 'string',
      description:
        'Table to read, optionally schema-qualified: public.customers. Exclusive with `query`. The stream is named after the table unless `stream` is given.',
    },
    query: {
      type: 'string',
      description:
        'A SELECT to read instead of a table, wrapped as a subquery for keyset paging. Exclusive with `table`; requires `stream`, and `cursorField` or `orderBy` for a stable order. A query is not introspected, so its cursor and order columns must be exact-typed and non-binary (integer within 2^53, text, date, timestamp): binary and approximate-float (float/double/real) order columns are unsupported, and on mysql so are integers above 2^53 and wide decimals. A read whose paging stops advancing fails rather than looping.',
    },
    stream: {
      type: 'string',
      minLength: 1,
      description:
        'Stream name, used as the NDJSON streamId. Required with `query`; defaults to the table name.',
    },
    columns: {
      type: 'array',
      items: { type: 'string' },
      minItems: 1,
      description: 'Columns to select. Default: every column of the table or query.',
      'x-portara': { ask: 'columns' },
    },
    cursorField: {
      type: 'string',
      description:
        'Column to resume from (keyset cursor). Must be sortable and never NULL: a monotonic id, a time-ordered id or a maintained updated_at; never an approximate float (float/double/real), which is refused. Overrides `incremental.cursorField`.',
      'x-portara': { ask: 'column' },
    },
    orderBy: {
      type: 'array',
      items: { type: 'string' },
      minItems: 1,
      description:
        'Query sources only: columns that make the read order total and deterministic, appended after `cursorField` as tie-breakers (or the whole order when there is no cursorField). A table is ordered by its cursor column and primary key.',
    },
    batchSize: { type: 'integer', minimum: 1, default: 1000, description: 'Rows per batch.' },
    statementTimeoutMs: {
      type: 'integer',
      minimum: 1,
      default: 300000,
      description: 'Per-statement timeout in milliseconds.',
    },
    onError: {
      enum: ['fail', 'reject'],
      default: 'fail',
      description:
        'Rows NULL in the cursor column (no keyset position) are probed on every read and written to .portara/rejects/<runId>/<stream>.ndjson. fail: the read then stops, and the rejects file holds at most maxRejects+1 rows (the probe is LIMIT-bounded). reject: it warns and reads on without them.',
    },
    maxRejects: {
      type: 'integer',
      minimum: 0,
      default: 100,
      description:
        'More rejected rows than this fail the read, even with onError: reject. Under onError: fail the rejects file holds at most maxRejects+1 rows (the probe is LIMIT-bounded).',
    },
    incremental: {
      type: 'object',
      additionalProperties: false,
      description: 'Folded in from the pipeline incremental: block.',
      properties: {
        cursorField: {
          type: 'string',
          description:
            'Column to read the cursor value from; `cursorField` at the source level wins.',
          'x-portara': { ask: 'column' },
        },
        overlap: {
          ...duration,
          description:
            'How far before the last cursor a resume re-reads, e.g. 1h, for a timestamp cursor whose rows can commit out of order. The key absorbs the re-read duplicates.',
        },
        overlapDays: {
          type: 'integer',
          minimum: 0,
          description:
            'Whole days to re-read before the last cursor, as an alternative to `overlap`.',
        },
        start: {
          type: 'string',
          minLength: 1,
          description:
            'Lower bound of the cursor when there is no cursor yet, or for every read when `portara extract --since` is given: an ISO date or date-time.',
        },
      },
    },
    key: {
      type: 'object',
      additionalProperties: false,
      description: 'Folded in from the pipeline key: block.',
      properties: {
        strategy: {
          enum: ['natural', 'content-hash'],
          description:
            'natural: key on `fields` (default: the primary key). content-hash: sha256 of the row.',
        },
        fields: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          description: 'Natural key column names, used instead of the primary key.',
        },
      },
    },
  },
})

const sourceCapabilities: ConnectorManifest['capabilities'] = {
  incremental: true,
  cursorKinds: ['keyset', 'none'],
  declaredSchema: false,
}

export const postgresSourceManifest: ConnectorManifest = {
  manifestVersion: 1,
  id: 'postgres',
  kind: 'source',
  displayName: 'PostgreSQL',
  version: '0.0.0',
  description:
    'Extracts rows from a PostgreSQL table or query, resuming from a keyset cursor on a sortable column.',
  interface: 'database',
  configSchema: sourceConfigSchema('postgres://user:pass@host:5432/db'),
  capabilities: sourceCapabilities,
  examples: [
    {
      title: 'Nightly sync of a table on an updated_at cursor',
      config: {
        connection: '${env.CRM_URL}',
        table: 'customers',
        incremental: { cursorField: 'updated_at', overlap: '1h' },
        batchSize: 1000,
      },
    },
  ],
}

export const mysqlSourceManifest: ConnectorManifest = {
  manifestVersion: 1,
  id: 'mysql',
  kind: 'source',
  displayName: 'MySQL',
  version: '0.0.0',
  description:
    'Extracts rows from a MySQL table or query, resuming from a keyset cursor on a sortable column.',
  interface: 'database',
  configSchema: sourceConfigSchema('mysql://user:pass@host:3306/db'),
  capabilities: sourceCapabilities,
  examples: [
    {
      title: 'Nightly sync of a table on an updated_at cursor',
      config: {
        connection: '${env.CRM_URL}',
        table: 'customers',
        incremental: { cursorField: 'updated_at', overlap: '1h' },
        batchSize: 1000,
      },
    },
  ],
}
