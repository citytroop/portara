import type { ColumnKind } from '@portara-io/core'

export interface SqlDialect {
  id: 'postgres' | 'mysql'
  /** Dialect column type for a kind; merge-key/text columns that must be indexable differ. */
  columnType(kind: ColumnKind, opts?: { indexable?: boolean }): string
  /** Map an information-schema data type back to a kind; unknown → undefined (treated as string). */
  kindOf(dataType: string): ColumnKind | undefined
  quote(identifier: string): string
  /** Longest identifier the engine accepts: Postgres truncates past it, MySQL errors. */
  maxIdentifier: number
  /** Can a column of this data type carry a unique index? MySQL refuses unbounded text. */
  indexableType(dataType: string): boolean
  /** 'retryable' FK, 'terminal' data/constraint, 'run' connection/auth — from a driver error. */
  classify(err: unknown): { scope: 'row' | 'run'; errorClass: 'retryable' | 'terminal' }
}

type Classification = ReturnType<SqlDialect['classify']>
const ROW_RETRYABLE: Classification = { scope: 'row', errorClass: 'retryable' }
const ROW_TERMINAL: Classification = { scope: 'row', errorClass: 'terminal' }
const RUN: Classification = { scope: 'run', errorClass: 'terminal' }

const PG_TYPES: Record<ColumnKind, string> = {
  boolean: 'boolean',
  integer: 'bigint',
  number: 'double precision',
  string: 'text',
  timestamp: 'timestamptz',
  json: 'jsonb',
}

const PG_KINDS: Record<string, ColumnKind> = {
  bool: 'boolean',
  boolean: 'boolean',
  int2: 'integer',
  int4: 'integer',
  int8: 'integer',
  smallint: 'integer',
  integer: 'integer',
  bigint: 'integer',
  float4: 'number',
  float8: 'number',
  numeric: 'number',
  real: 'number',
  'double precision': 'number',
  text: 'string',
  varchar: 'string',
  'character varying': 'string',
  timestamptz: 'timestamp',
  timestamp: 'timestamp',
  'timestamp with time zone': 'timestamp',
  'timestamp without time zone': 'timestamp',
  jsonb: 'json',
  json: 'json',
}

export const postgresDialect: SqlDialect = {
  id: 'postgres',
  columnType: (kind) => PG_TYPES[kind],
  kindOf: (dataType) => PG_KINDS[dataType.toLowerCase()],
  quote: (identifier) => `"${identifier.replaceAll('"', '""')}"`,
  maxIdentifier: 63, // NAMEDATALEN - 1; past this Postgres truncates silently
  indexableType: () => true, // postgres indexes text of any length
  classify(err) {
    const code = String((err as { code?: unknown } | null)?.code ?? '')
    if (code === '23503') return ROW_RETRYABLE
    if (['23505', '23502', '23514', '42804'].includes(code) || code.startsWith('22'))
      return ROW_TERMINAL
    return RUN // 08*, 28*, 3D*, 57*, 42501 and anything unknown: fail closed
  },
}

const MYSQL_TYPES: Record<ColumnKind, string> = {
  boolean: 'tinyint(1)',
  integer: 'bigint',
  number: 'double',
  string: 'longtext',
  timestamp: 'datetime(6)',
  json: 'json',
}

const MYSQL_KINDS: Record<string, ColumnKind> = {
  tinyint: 'boolean',
  bigint: 'integer',
  int: 'integer',
  smallint: 'integer',
  double: 'number',
  float: 'number',
  decimal: 'number',
  longtext: 'string',
  text: 'string',
  varchar: 'string',
  datetime: 'timestamp',
  timestamp: 'timestamp',
  json: 'json',
}

/** MySQL error 1170: these need a key length, so a merge key cannot be left as one. */
const MYSQL_UNINDEXABLE = new Set(['tinytext', 'text', 'mediumtext', 'longtext'])

const MYSQL_ROW_TERMINAL = new Set([1062, 1048, 1264, 1366, 1292, 3140, 1406])

export const mysqlDialect: SqlDialect = {
  id: 'mysql',
  columnType: (kind, opts) =>
    kind === 'string' && opts?.indexable ? 'varchar(255)' : MYSQL_TYPES[kind],
  kindOf: (dataType) => MYSQL_KINDS[dataType.toLowerCase()],
  quote: (identifier) => `\`${identifier.replaceAll('`', '``')}\``,
  maxIdentifier: 64, // past this MySQL raises error 1059
  indexableType: (dataType) => !MYSQL_UNINDEXABLE.has(dataType.toLowerCase()),
  classify(err) {
    const errno = Number((err as { errno?: unknown } | null)?.errno)
    if (errno === 1452) return ROW_RETRYABLE
    if (MYSQL_ROW_TERMINAL.has(errno)) return ROW_TERMINAL
    return RUN // 1044/1045/1142/2002/2003/2013 and anything unknown: fail closed
  },
}
