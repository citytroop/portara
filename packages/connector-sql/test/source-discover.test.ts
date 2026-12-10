import type { SourceEngine, SourceEngineModule, StreamDescriptor } from '@portara-io/core'

import { columnKindOf, type JsonSchema } from '@portara-io/core'
import { makeEngineContext } from '@portara-io/testkit'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  mysqlDialect,
  mysqlSourceEngine,
  postgresDialect,
  postgresSourceEngine,
  type SqlDialect,
} from '../src/index.js'
import { SqlSourceConfigError, type SqlSourceConfig } from '../src/source-plan.js'
import { maybe, mysqlFlavour, pgFlavour, type Admin } from './flavours.js'

const flavours = [
  { flavour: pgFlavour, dialect: postgresDialect, mod: postgresSourceEngine },
  { flavour: mysqlFlavour, dialect: mysqlDialect, mod: mysqlSourceEngine },
] satisfies {
  flavour: typeof pgFlavour
  dialect: SqlDialect
  mod: SourceEngineModule<SqlSourceConfig>
}[]

for (const { flavour: f, dialect, mod } of flavours) {
  maybe(`${f.name} source discover()`, () => {
    let url = ''
    let admin: Admin
    let stop: () => Promise<void>
    const open: SourceEngine[] = []
    const pg = f.name === 'postgres'

    beforeAll(async () => {
      ;({ url, admin, stop } = await f.start())
      for (const t of ['t_pk', 't_composite', 't_nopk'])
        await admin.exec(`DROP TABLE IF EXISTS ${f.q(t)}`)
      await admin.exec(
        pg
          ? 'CREATE TABLE t_pk (id serial primary key, name text, updated_at timestamp)'
          : 'CREATE TABLE t_pk (id int auto_increment primary key, name text, updated_at timestamp NULL)',
      )
      await admin.exec('CREATE TABLE t_composite (a int, b int, c text, primary key (b, a))')
      await admin.exec('CREATE TABLE t_nopk (x int, y text)')
      if (pg) {
        await admin.exec('DROP SCHEMA IF EXISTS other CASCADE')
        await admin.exec('CREATE SCHEMA other')
        await admin.exec('CREATE TABLE other.t_other (k text primary key)')
      }
    })
    afterAll(async () => {
      for (const e of open) await e.close?.()
      for (const t of ['t_pk', 't_composite', 't_nopk'])
        await admin?.exec(`DROP TABLE IF EXISTS ${f.q(t)}`).catch(() => undefined)
      if (pg) await admin?.exec('DROP SCHEMA IF EXISTS other CASCADE').catch(() => undefined)
      await stop?.()
    })

    const discover = async (
      config: Omit<SqlSourceConfig, 'connection'>,
    ): Promise<StreamDescriptor[]> => {
      const engine = await mod.create({ connection: url, ...config }, makeEngineContext())
      open.push(engine)
      return engine.discover()
    }
    const only = async (config: Omit<SqlSourceConfig, 'connection'>): Promise<StreamDescriptor> => {
      const streams = await discover(config)
      expect(streams).toHaveLength(1)
      return streams[0] as StreamDescriptor
    }

    it('a single-column primary key is the key and the fallback cursor', async () => {
      const d = await only({ table: 't_pk' })
      expect(d).toEqual({
        name: 't_pk',
        schema: {
          type: 'object',
          properties: {
            id: { type: 'integer' },
            name: { type: ['string', 'null'] },
            updated_at: { type: ['string', 'null'], format: 'date-time' },
          },
        },
        keyFields: ['id'],
        cursorField: 'id',
        supportsIncremental: true,
      })
    })

    it('descriptor kinds are what dialect.kindOf says of the information_schema types', async () => {
      const d = await only({ table: 't_pk' })
      const rows = await admin.query(
        `SELECT column_name AS c, data_type AS t FROM information_schema.columns
         WHERE table_name = 't_pk' AND table_schema = ${pg ? 'current_schema()' : 'database()'}`,
      )
      const props = (d.schema as { properties: Record<string, JsonSchema> }).properties
      expect(rows).toHaveLength(3)
      for (const r of rows)
        expect(columnKindOf(props[String(r['c'])] as JsonSchema)).toBe(
          dialect.kindOf(String(r['t'])),
        )
    })

    it('a composite primary key keys in key order and is not incremental without cursorField', async () => {
      const d = await only({ table: 't_composite' })
      expect(d.keyFields).toEqual(['b', 'a'])
      expect(d.cursorField).toBeUndefined()
      expect(d.supportsIncremental).toBe(false)
    })

    it('a declared cursorField overrides the primary-key fallback', async () => {
      const d = await only({ table: 't_pk', cursorField: 'updated_at' })
      expect(d).toMatchObject({ keyFields: ['id'], cursorField: 'updated_at' })
      expect(d.supportsIncremental).toBe(true)
      const viaIncremental = await only({
        table: 't_pk',
        incremental: { cursorField: 'updated_at' },
      })
      expect(viaIncremental.cursorField).toBe('updated_at')
    })

    it('declared key.fields replace the primary key; a stream name is kept verbatim', async () => {
      const d = await only({ table: 't_pk', stream: 'MyCustomers', key: { fields: ['name'] } })
      expect(d).toMatchObject({ name: 'MyCustomers', keyFields: ['name'] })
    })

    it('a content-hash key strategy declares no key fields', async () => {
      const d = await only({ table: 't_pk', key: { strategy: 'content-hash' } })
      expect(d.keyFields).toBeUndefined()
    })

    it('a table without a primary key has no key fields and no incremental read', async () => {
      const d = await only({ table: 't_nopk', columns: ['y'] })
      expect(d).toEqual({
        name: 't_nopk',
        schema: { type: 'object', properties: { y: { type: ['string', 'null'] } } },
        supportsIncremental: false,
      })
    })

    it('columns restrict the descriptor schema, in the declared order', async () => {
      const d = await only({ table: 't_pk', columns: ['updated_at', 'id'] })
      expect(Object.keys((d.schema as { properties: object }).properties)).toEqual([
        'updated_at',
        'id',
      ])
    })

    it('the schema option (and a qualified table) find the table; another schema does not', async () => {
      const home = pg ? 'public' : String((await admin.query('SELECT database() AS db'))[0]?.['db'])
      expect((await only({ table: 't_pk', schema: home })).name).toBe('t_pk')
      expect((await only({ table: `${home}.t_pk` })).name).toBe(`${home}.t_pk`)
      await expect(discover({ table: 't_pk', schema: 'no_such_schema' })).rejects.toBeInstanceOf(
        SqlSourceConfigError,
      )
      if (pg)
        expect(await only({ table: 't_other', schema: 'other' })).toMatchObject({
          name: 't_other',
          keyFields: ['k'],
          cursorField: 'k',
        })
    })

    it('fails closed on a missing table', async () => {
      await expect(discover({ table: 'no_such_table' })).rejects.toBeInstanceOf(
        SqlSourceConfigError,
      )
    })

    it('fails closed on a cursorField, columns entry or key field not in the table', async () => {
      for (const bad of [
        { cursorField: 'bogus' },
        { incremental: { cursorField: 'bogus' } },
        { columns: ['id', 'bogus'] },
        { key: { fields: ['bogus'] } },
      ])
        await expect(discover({ table: 't_pk', ...bad })).rejects.toBeInstanceOf(
          SqlSourceConfigError,
        )
    })

    it('fails closed when columns omit the cursor, a primary-key column or a key field', async () => {
      for (const bad of [
        { columns: ['name'] }, // the PK (also the fallback cursor)
        { columns: ['id', 'name'], cursorField: 'updated_at' }, // the cursor
        { table: 't_composite', columns: ['a', 'c'] }, // part of a composite PK
        { columns: ['id', 'updated_at'], key: { fields: ['name'] } }, // a key field
      ])
        await expect(discover({ table: 't_pk', ...bad })).rejects.toBeInstanceOf(
          SqlSourceConfigError,
        )
    })
  })
}

describe('sql source discover() of a query (no database)', () => {
  // Nothing listens on port 1: any SQL sent (information_schema included) would fail the test.
  const unreachable = {
    postgres: 'postgres://u:p@127.0.0.1:1/d',
    mysql: 'mysql://u:p@127.0.0.1:1/d',
  }

  for (const mod of [postgresSourceEngine, mysqlSourceEngine]) {
    const id = mod.manifest.id as 'postgres' | 'mysql'

    it(`${id}: one stream named by config.stream, incremental iff cursorField, no SQL`, async () => {
      const base = { connection: unreachable[id], query: 'SELECT a, b FROM t;', stream: 'Q' }
      const withCursor = await mod.create(
        { ...base, cursorField: 'a', key: { fields: ['b'] } },
        makeEngineContext(),
      )
      expect(await withCursor.discover()).toEqual([
        { name: 'Q', keyFields: ['b'], cursorField: 'a', supportsIncremental: true },
      ])
      await withCursor.close?.()
      const ordered = await mod.create({ ...base, orderBy: ['a'] }, makeEngineContext())
      expect(await ordered.discover()).toEqual([{ name: 'Q', supportsIncremental: false }])
      await ordered.close?.()
    })

    it(`${id}: a malformed config fails at create, before any connection`, () => {
      expect(() =>
        mod.create(
          { connection: unreachable[id], table: 't', query: 'select 1' },
          makeEngineContext(),
        ),
      ).toThrow(SqlSourceConfigError)
      expect(() =>
        mod.create({ connection: 'not a dsn', table: 't' }, makeEngineContext()),
      ).toThrow(SqlSourceConfigError)
    })
  }
})
