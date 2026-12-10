import { noopLogger } from '@portara-io/core'
import { describe, expect, it } from 'vitest'

import { connect } from '../src/connect.js'
import { mysqlDialect, postgresDialect } from '../src/dialect.js'
import {
  pageQuery,
  parseOverlap,
  planSource,
  SqlSourceConfigError,
  type SqlSourceConfig,
} from '../src/source-plan.js'

const pgDsn = 'postgres://u@h:5432/d'
const myDsn = 'mysql://u@h:3306/d'

describe('planSource', () => {
  it('plans a table source, the stream named after the table', () => {
    const plan = planSource({ connection: pgDsn, table: 'customers', cursorField: 'updated_at' })
    expect(plan).toEqual({
      stream: 'customers',
      kind: 'table',
      schema: undefined,
      table: 'customers',
      query: undefined,
      columns: undefined,
      declaredCursorField: 'updated_at',
      orderBy: [],
    })
  })

  it('splits a schema-qualified table, the stream keeping the name verbatim', () => {
    const plan = planSource({ connection: pgDsn, table: 'public.Order' })
    expect(plan).toMatchObject({ stream: 'public.Order', schema: 'public', table: 'Order' })
  })

  it('takes the schema option, and refuses a second, different qualifier', () => {
    expect(planSource({ connection: pgDsn, schema: 'app', table: 't' }).schema).toBe('app')
    expect(() => planSource({ connection: pgDsn, schema: 'app', table: 'other.t' })).toThrow(
      SqlSourceConfigError,
    )
  })

  it('falls back to incremental.cursorField; the source-level cursorField wins', () => {
    const base: SqlSourceConfig = { connection: pgDsn, table: 't' }
    expect(planSource({ ...base, incremental: { cursorField: 'ts' } }).declaredCursorField).toBe(
      'ts',
    )
    expect(
      planSource({ ...base, cursorField: 'id', incremental: { cursorField: 'ts' } })
        .declaredCursorField,
    ).toBe('id')
  })

  it('refuses table and query together', () => {
    expect(() =>
      planSource({ connection: pgDsn, table: 't', query: 'select 1', stream: 's', orderBy: ['a'] }),
    ).toThrow(SqlSourceConfigError)
  })

  it('refuses orderBy on a table source rather than ignoring it', () => {
    expect(() => planSource({ connection: pgDsn, table: 't', orderBy: ['a'] })).toThrow(
      /orderBy is only for query sources/,
    )
    expect(() => planSource({ connection: pgDsn, table: 't', orderBy: ['a'] })).toThrow(
      SqlSourceConfigError,
    )
  })

  it('refuses neither table nor query', () => {
    expect(() => planSource({ connection: pgDsn })).toThrow(SqlSourceConfigError)
  })

  it('refuses a query without a stream name', () => {
    expect(() => planSource({ connection: pgDsn, query: 'select 1', cursorField: 'id' })).toThrow(
      /stream/,
    )
  })

  it('refuses a query with neither cursorField nor orderBy', () => {
    expect(() => planSource({ connection: pgDsn, query: 'select 1', stream: 's' })).toThrow(
      /cursorField|orderBy/,
    )
  })

  it('accepts a query ordered by orderBy only, with no declared cursor', () => {
    const plan = planSource({
      connection: pgDsn,
      query: 'select a, b from t',
      stream: 's',
      orderBy: ['a', 'b'],
    })
    expect(plan.kind).toBe('query')
    expect(plan.declaredCursorField).toBeUndefined()
    expect(plan.orderBy).toEqual(['a', 'b'])
    expect(plan.query).toBe('select a, b from t')
  })

  it('refuses an empty columns list', () => {
    expect(() => planSource({ connection: pgDsn, table: 't', columns: [] })).toThrow(
      SqlSourceConfigError,
    )
  })
})

describe('pageQuery', () => {
  const pg = connect('postgres', pgDsn, noopLogger)
  const my = connect('mysql', myDsn, noopLogger)
  const table = planSource({ connection: pgDsn, table: 'tx', cursorField: 'updated_at' })
  const resolved = { schema: 'public', orderColumns: ['updated_at', 'id'] }

  it('first page: no WHERE, ordered by the order columns, a bound LIMIT', () => {
    const q = pageQuery(pg, postgresDialect, table, resolved, undefined, 500)
    expect(q.sql).toBe('SELECT * FROM "public"."tx" ORDER BY "updated_at", "id" LIMIT $1')
    expect(q.parameters).toEqual([500])
    const m = pageQuery(my, mysqlDialect, table, resolved, undefined, 500)
    expect(m.sql).toBe('SELECT * FROM `public`.`tx` ORDER BY `updated_at`, `id` LIMIT ?')
    expect(m.parameters).toEqual([500])
  })

  it('mid-read: an exclusive row-tuple comparison, every value bound', () => {
    const boundary = { values: ['2026-01-01T00:00:00.000Z', 42], inclusive: false }
    const q = pageQuery(pg, postgresDialect, table, resolved, boundary, 10)
    expect(q.sql).toBe(
      'SELECT * FROM "public"."tx" WHERE ("updated_at", "id") > ($1, $2) ORDER BY "updated_at", "id" LIMIT $3',
    )
    expect(q.parameters).toEqual(['2026-01-01T00:00:00.000Z', 42, 10])
    const m = pageQuery(my, mysqlDialect, table, resolved, boundary, 10)
    expect(m.sql).toBe(
      'SELECT * FROM `public`.`tx` WHERE (`updated_at`, `id`) > (?, ?) ORDER BY `updated_at`, `id` LIMIT ?',
    )
    expect(m.parameters).toEqual(['2026-01-01T00:00:00.000Z', 42, 10])
  })

  it('a single order column compares as a scalar', () => {
    const q = pageQuery(
      pg,
      postgresDialect,
      table,
      { schema: undefined, orderColumns: ['id'] },
      { values: [7], inclusive: false },
      10,
    )
    expect(q.sql).toBe('SELECT * FROM "tx" WHERE "id" > $1 ORDER BY "id" LIMIT $2')
    expect(q.parameters).toEqual([7, 10])
  })

  it('resume: an inclusive boundary compares the cursor column alone with >=', () => {
    const boundary = { values: ['2026-01-01T00:00:00.000Z'], inclusive: true }
    const q = pageQuery(pg, postgresDialect, table, resolved, boundary, 10)
    expect(q.sql).toBe(
      'SELECT * FROM "public"."tx" WHERE "updated_at" >= $1 ORDER BY "updated_at", "id" LIMIT $2',
    )
    expect(q.parameters).toEqual(['2026-01-01T00:00:00.000Z', 10])
    const m = pageQuery(my, mysqlDialect, table, resolved, boundary, 10)
    expect(m.sql).toBe(
      'SELECT * FROM `public`.`tx` WHERE `updated_at` >= ? ORDER BY `updated_at`, `id` LIMIT ?',
    )
  })

  it('columns: an explicit, quoted select list, never *', () => {
    const plan = planSource({ connection: pgDsn, table: 'tx', columns: ['id', 'updated_at'] })
    const q = pageQuery(pg, postgresDialect, plan, resolved, undefined, 10)
    expect(q.sql).toBe(
      'SELECT "id", "updated_at" FROM "public"."tx" ORDER BY "updated_at", "id" LIMIT $1',
    )
    expect(q.sql).not.toContain('*')
  })

  it('quotes a reserved table and column name in both dialects', () => {
    const plan = planSource({ connection: pgDsn, table: 'Order', columns: ['select', 'id'] })
    const r = { schema: undefined, orderColumns: ['select', 'id'] }
    const boundary = { values: ['a', 1], inclusive: false }
    expect(pageQuery(pg, postgresDialect, plan, r, boundary, 5).sql).toBe(
      'SELECT "select", "id" FROM "Order" WHERE ("select", "id") > ($1, $2) ORDER BY "select", "id" LIMIT $3',
    )
    expect(pageQuery(my, mysqlDialect, plan, r, boundary, 5).sql).toBe(
      'SELECT `select`, `id` FROM `Order` WHERE (`select`, `id`) > (?, ?) ORDER BY `select`, `id` LIMIT ?',
    )
  })

  it('escapes a quote character inside an identifier', () => {
    const plan = planSource({ connection: pgDsn, table: 'we"ird' })
    const q = pageQuery(
      pg,
      postgresDialect,
      plan,
      { schema: undefined, orderColumns: ['id'] },
      undefined,
      1,
    )
    expect(q.sql).toBe('SELECT * FROM "we""ird" ORDER BY "id" LIMIT $1')
  })

  it('a query source is wrapped as an aliased subquery, trailing semicolon dropped', () => {
    const plan = planSource({
      connection: pgDsn,
      query: 'select id, ts from events where kind = 1;  ',
      stream: 'events',
      cursorField: 'ts',
    })
    const r = { schema: 'ignored', orderColumns: ['ts', 'id'] }
    const q = pageQuery(pg, postgresDialect, plan, r, { values: [1, 2], inclusive: false }, 10)
    expect(q.sql).toBe(
      'SELECT * FROM (select id, ts from events where kind = 1) AS "sub" WHERE ("ts", "id") > ($1, $2) ORDER BY "ts", "id" LIMIT $3',
    )
    const m = pageQuery(my, mysqlDialect, plan, r, undefined, 10)
    expect(m.sql).toBe(
      'SELECT * FROM (select id, ts from events where kind = 1) AS `sub` ORDER BY `ts`, `id` LIMIT ?',
    )
  })

  it('refuses a boundary whose arity does not match the order columns', () => {
    expect(() =>
      pageQuery(pg, postgresDialect, table, resolved, { values: [1], inclusive: false }, 10),
    ).toThrow(/boundary/)
    expect(() =>
      pageQuery(pg, postgresDialect, table, resolved, { values: [1, 2], inclusive: true }, 10),
    ).toThrow(/boundary/)
  })

  it('refuses empty order columns', () => {
    expect(() =>
      pageQuery(pg, postgresDialect, table, { schema: undefined, orderColumns: [] }, undefined, 10),
    ).toThrow(/order/)
  })
})

describe('parseOverlap', () => {
  it('reads ms, s, m, h and d', () => {
    expect(parseOverlap('500ms')).toBe(500)
    expect(parseOverlap('30s')).toBe(30_000)
    expect(parseOverlap('30m')).toBe(1_800_000)
    expect(parseOverlap('1h')).toBe(3_600_000)
    expect(parseOverlap('2d')).toBe(172_800_000)
  })

  it('refuses anything else', () => {
    for (const bad of ['', '1', 'h', '1.5h', '-1h', '1w', ' 1h'])
      expect(() => parseOverlap(bad), bad).toThrow(SqlSourceConfigError)
  })
})

describe('connect error factory', () => {
  it('raises the caller-supplied error class for a bad DSN', () => {
    expect(() =>
      connect('postgres', 'not a dsn', noopLogger, (m) => new SqlSourceConfigError(m)),
    ).toThrow(SqlSourceConfigError)
  })
})
