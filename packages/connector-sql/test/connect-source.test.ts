import type * as Kysely from 'kysely'
import type * as Mysql2 from 'mysql2'
import type Pg from 'pg'

import { noopLogger } from '@portara-io/core'
import { describe, expect, it, vi } from 'vitest'

// Capture what connect/connectSource hand to the drivers and dialects, then build the real ones.
const seen = vi.hoisted(() => ({
  pgPool: [] as Record<string, unknown>[],
  mysqlPool: [] as Record<string, unknown>[],
  dialect: [] as Record<string, unknown>[],
}))

vi.mock('pg', async (importOriginal) => {
  const actual = ((await importOriginal()) as { default: typeof Pg }).default
  class Pool extends actual.Pool {
    constructor(config: Record<string, unknown>) {
      seen.pgPool.push(config)
      super(config)
    }
  }
  return { default: { ...actual, Pool } }
})

vi.mock('mysql2', async (importOriginal) => {
  const actual = await importOriginal<typeof Mysql2>()
  return {
    ...actual,
    createPool: (config: Record<string, unknown>) => {
      seen.mysqlPool.push(config)
      return actual.createPool(config)
    },
  }
})

vi.mock('kysely', async (importOriginal) => {
  const actual = await importOriginal<typeof Kysely>()
  class PostgresDialect extends actual.PostgresDialect {
    constructor(config: ConstructorParameters<typeof actual.PostgresDialect>[0]) {
      seen.dialect.push(config as unknown as Record<string, unknown>)
      super(config)
    }
  }
  class MysqlDialect extends actual.MysqlDialect {
    constructor(config: ConstructorParameters<typeof actual.MysqlDialect>[0]) {
      seen.dialect.push(config as unknown as Record<string, unknown>)
      super(config)
    }
  }
  return { ...actual, PostgresDialect, MysqlDialect }
})

const { connect, connectSource } = await import('../src/connect.js')
const { mysqlTypeCast, pgTypeParser } = await import('../src/source-values.js')

const last = <T>(xs: T[]): T => xs[xs.length - 1] as T

describe('connectSource installs the source hooks', () => {
  it('postgres: the pool parses through pgTypeParser and each session is pinned', async () => {
    const db = connectSource('postgres', 'postgres://u@h:5432/d', noopLogger)
    expect((last(seen.pgPool).types as { getTypeParser: unknown }).getTypeParser).toBe(pgTypeParser)
    expect(typeof last(seen.dialect).onCreateConnection).toBe('function')
    await db.destroy()
  })
  it('mysql: the pool casts through mysqlTypeCast at UTC and each session is pinned', async () => {
    const db = connectSource('mysql', 'mysql://u@h:3306/d', noopLogger)
    expect(last(seen.mysqlPool).typeCast).toBe(mysqlTypeCast)
    expect(last(seen.mysqlPool).timezone).toBe('Z')
    expect(typeof last(seen.dialect).onCreateConnection).toBe('function')
    await db.destroy()
  })
  it('connect (the destination) installs none of them', async () => {
    const pgDb = connect('postgres', 'postgres://u@h:5432/d', noopLogger)
    expect(last(seen.pgPool).types).toBeUndefined()
    expect(last(seen.dialect).onCreateConnection).toBeUndefined()
    const myDb = connect('mysql', 'mysql://u@h:3306/d', noopLogger)
    expect(last(seen.mysqlPool).typeCast).toBeUndefined()
    expect(last(seen.dialect).onCreateConnection).toBeUndefined()
    await Promise.all([pgDb.destroy(), myDb.destroy()])
  })
})
