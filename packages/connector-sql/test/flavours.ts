import type { DestinationEngineModule } from '@portara-io/core'

import { MySqlContainer } from '@testcontainers/mysql'
import { PostgreSqlContainer } from '@testcontainers/postgresql'
import { createPool } from 'mysql2/promise'
import { execSync } from 'node:child_process'
import pg from 'pg'
import { describe } from 'vitest'

import { mysqlEngine, postgresEngine, type SqlTargetConfig } from '../src/index.js'

/** Shared by the container suites: Docker detection and the postgres/mysql flavours. */
const hasDocker = (() => {
  try {
    execSync('docker info', { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()
if (!hasDocker)
  console.warn('\n!! docker unavailable: SKIPPING the Postgres/MySQL container suites\n')
/** `describe`, or `describe.skip` when Docker is unavailable. */
export function maybe(name: string, fn: () => void): void {
  ;(hasDocker ? describe : describe.skip)(name, fn)
}

export interface Admin {
  query(sql: string): Promise<Record<string, unknown>[]>
  exec(sql: string): Promise<void>
  close(): Promise<void>
}

export interface Flavour {
  name: string
  mod: DestinationEngineModule<SqlTargetConfig>
  q(id: string): string
  start(): Promise<{ url: string; stop(): Promise<void>; admin: Admin }>
  timestampType: string
}

export const pgFlavour: Flavour = {
  name: 'postgres',
  mod: postgresEngine,
  q: (id) => `"${id}"`,
  timestampType: 'timestamp with time zone',
  async start() {
    // PORTARA_TEST_PG_URL points the suite at an existing server instead of a container.
    const external = process.env['PORTARA_TEST_PG_URL']
    const c =
      external === undefined
        ? await new PostgreSqlContainer(
            process.env['PORTARA_TEST_PG_IMAGE'] ?? 'postgres:16',
          ).start()
        : undefined
    const url = c?.getConnectionUri() ?? (external as string)
    const pool = new pg.Pool({ connectionString: url, max: 2 })
    return {
      url,
      stop: async () => {
        await pool.end()
        await c?.stop()
      },
      admin: {
        query: async (sql) => (await pool.query(sql)).rows as Record<string, unknown>[],
        exec: async (sql) => void (await pool.query(sql)),
        close: async () => undefined,
      },
    }
  },
}

export const mysqlFlavour: Flavour = {
  name: 'mysql',
  mod: mysqlEngine,
  q: (id) => `\`${id}\``,
  timestampType: 'datetime',
  async start() {
    const c = await new MySqlContainer(process.env['PORTARA_TEST_MYSQL_IMAGE'] ?? 'mysql:8').start()
    const pool = createPool(c.getConnectionUri())
    return {
      url: c.getConnectionUri(),
      stop: async () => {
        await pool.end()
        await c.stop()
      },
      admin: {
        query: async (sql) => (await pool.query(sql))[0] as Record<string, unknown>[],
        exec: async (sql) => void (await pool.query(sql)),
        close: async () => undefined,
      },
    }
  },
}
