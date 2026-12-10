import { DestinationConfigError, type Logger } from '@portara-io/core'
import {
  CompiledQuery,
  Kysely,
  MysqlDialect,
  PostgresDialect,
  type DatabaseConnection,
} from 'kysely'
import { createPool } from 'mysql2'
import pg from 'pg'

import { SqlSourceConfigError } from './source-plan.js'
import { mysqlTypeCast, pgTypeParser } from './source-values.js'

/** Untyped handle: tables are user-named at run time. */
export type Db = Kysely<Record<string, Record<string, unknown>>>

const SCHEMES = {
  postgres: ['postgres:', 'postgresql:'],
  mysql: ['mysql:'],
} as const

/**
 * DSN to a Kysely instance. The scheme must match the engine id; a malformed DSN throws
 * `errorOf(message)` — `DestinationConfigError` unless a source passes its own — before any
 * socket is opened (pools connect lazily).
 */
export function connect(
  id: 'postgres' | 'mysql',
  dsn: string,
  logger: Logger,
  errorOf: (message: string) => Error = (m) => new DestinationConfigError(m),
): Db {
  return build(id, dsn, logger, errorOf, false)
}

/**
 * `connect` for a source: the same DSN rules (failing with `SqlSourceConfigError`) and pools,
 * plus the value normalization of `source-values.ts` — pg through the pool's `types`, mysql2
 * through `typeCast` — and every session pinned to UTC (pg also to ISO DateStyle) so temporal
 * text is the same whatever the server's defaults.
 */
export function connectSource(id: 'postgres' | 'mysql', dsn: string, logger: Logger): Db {
  return build(id, dsn, logger, (m) => new SqlSourceConfigError(m), true)
}

const onSession =
  (...statements: string[]) =>
  async (connection: DatabaseConnection): Promise<void> => {
    for (const s of statements) await connection.executeQuery(CompiledQuery.raw(s))
  }

function build(
  id: 'postgres' | 'mysql',
  dsn: string,
  logger: Logger,
  errorOf: (message: string) => Error,
  source: boolean,
): Db {
  let url: URL
  try {
    url = new URL(dsn)
  } catch {
    throw errorOf(`${id}: connection is not a valid ${id}:// DSN`)
  }
  if (!(SCHEMES[id] as readonly string[]).includes(url.protocol))
    throw errorOf(`${id}: connection must start with ${SCHEMES[id][0]}// (got ${url.protocol}//)`)
  if (url.hostname === '') throw errorOf(`${id}: connection has no host`)

  if (id === 'postgres') {
    const pool = new pg.Pool({
      connectionString: dsn,
      max: 4,
      ...(source
        ? { types: { getTypeParser: pgTypeParser as typeof pg.types.getTypeParser } }
        : {}),
    })
    // An idle client dropped by the server must not crash the process with an unhandled 'error'.
    pool.on('error', (e) => logger.warn('postgres idle client error', { message: e.message }))
    return new Kysely({
      dialect: new PostgresDialect({
        pool,
        ...(source
          ? { onCreateConnection: onSession("SET TIME ZONE 'UTC'", 'SET DateStyle = ISO') }
          : {}),
      }),
    })
  }
  // pg parses its own DSN, so its query parameters (sslmode, ...) pass through natively. For
  // mysql nothing is mapped, so any query parameter is refused rather than silently dropped.
  if (url.search !== '')
    throw errorOf(
      'mysql: connection query parameters (e.g. ssl, connectTimeout) are not supported and would be ignored; remove them',
    )
  const database = decodeURIComponent(url.pathname.replace(/^\//, ''))
  const pool = createPool({
    host: url.hostname,
    port: url.port === '' ? 3306 : Number(url.port),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    ...(database === '' ? {} : { database }),
    connectionLimit: 4,
    timezone: 'Z', // Date values are bound as UTC, never the host's local zone
    ...(source ? { typeCast: mysqlTypeCast } : {}),
  })
  return new Kysely({
    dialect: new MysqlDialect({
      pool,
      // TIMESTAMP columns are sent in the session zone: pin it so their text is UTC.
      ...(source ? { onCreateConnection: onSession("SET time_zone = '+00:00'") } : {}),
    }),
  })
}
