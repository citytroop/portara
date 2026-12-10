import {
  DestinationConfigError,
  DestinationWriteError,
  KEY_COLUMN,
  type DestinationConnector,
  type JsonObject,
  type JsonSchema,
  type RowEnvelope,
  type WriteDisposition,
} from '@portara-io/core'
import { destinationContract, makeEngineContext } from '@portara-io/testkit'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { mysqlEngine, postgresEngine } from '../src/index.js'
import { maybe, mysqlFlavour, pgFlavour, type Admin } from './flavours.js'

const env = (key: string, payload: JsonObject, ordinal: number): RowEnvelope => ({
  payload,
  meta: {
    idempotencyKey: key,
    sourceId: 's',
    streamId: 't',
    runId: 'run',
    batchId: 'b',
    ordinal,
    extractedAt: '2026-01-01T00:00:00.000Z',
  },
})

const schema: JsonSchema = {
  type: 'object',
  properties: { n: { type: 'integer' }, s: { type: 'string' } },
}
const MERGE: WriteDisposition = { mode: 'merge', keys: [KEY_COLUMN] }
const REPLACE: WriteDisposition = { mode: 'replace' }
const APPEND: WriteDisposition = { mode: 'append' }

/**
 * Harness normalisation (test code only): node-pg returns bigint as a string and
 * mysql2 may return Date objects, so integral numeric strings become numbers and Dates ISO strings.
 */
function normalise(row: Record<string, unknown>): JsonObject {
  return Object.fromEntries(
    Object.entries(row).map(([k, v]) => {
      if (typeof v === 'bigint') return [k, Number(v)]
      if (v instanceof Date) return [k, v.toISOString()]
      if (k !== KEY_COLUMN && typeof v === 'string' && /^-?\d{1,15}$/.test(v)) return [k, Number(v)]
      return [k, v as JsonObject[string]]
    }),
  ) as JsonObject
}

for (const f of [pgFlavour, mysqlFlavour]) {
  maybe(`${f.name} destination`, () => {
    let url = ''
    let admin: Admin
    let stop: () => Promise<void>
    let n = 0
    const open: DestinationConnector[] = []
    const created: string[] = []

    beforeAll(async () => {
      const started = await f.start()
      ;({ url, admin, stop } = started)
    })
    afterAll(async () => {
      for (const d of open) await d.close?.()
      // PORTARA_TEST_PG_URL must be a throwaway database; still, leave no t_N tables behind.
      for (const t of created.reverse())
        await admin.exec(`DROP TABLE IF EXISTS ${f.q(t)}`).catch(() => undefined)
      await stop?.()
    })

    const connector = async (table: string): Promise<DestinationConnector> => {
      const d = await f.mod.create({ connection: url, table }, makeEngineContext())
      open.push(d)
      return d
    }
    const freshTable = (): string => {
      const t = `t_${n++}`
      created.push(t)
      return t
    }

    destinationContract({ describe, it, expect }, async () => {
      const table = freshTable()
      return {
        create: () => connector(table),
        fetchAll: async () =>
          (await admin.query(`SELECT * FROM ${f.q(table)} ORDER BY ${f.q(KEY_COLUMN)}`)).map(
            normalise,
          ),
        stream: 't',
        poisonPayload: { n: 'not a number' },
        typed: true,
      }
    })

    describe(`${f.name} specifics`, () => {
      it('FK violation classifies retryable (spec 6.4)', async () => {
        const parent = freshTable()
        const child = freshTable()
        const idType = 'bigint'
        await admin.exec(`CREATE TABLE ${f.q(parent)} (id ${idType} PRIMARY KEY)`)
        const keyType = f.name === 'postgres' ? 'text' : 'varchar(255)'
        await admin.exec(
          `CREATE TABLE ${f.q(child)} (${f.q(KEY_COLUMN)} ${keyType} PRIMARY KEY, parent_id ${idType}, ` +
            `FOREIGN KEY (parent_id) REFERENCES ${f.q(parent)} (id))`,
        )
        const fkSchema: JsonSchema = {
          type: 'object',
          properties: { parent_id: { type: 'integer' } },
        }
        const dest = await connector(child)
        await dest.prepare('t', fkSchema, APPEND)
        const err = await dest
          .writeBatch('t', [env('c1', { parent_id: 99 }, 1)], APPEND)
          .catch((e: unknown) => e)
        await dest.finish?.('rollback')
        expect(err).toBeInstanceOf(DestinationWriteError)
        expect((err as DestinationWriteError).scope).toBe('row')
        expect((err as DestinationWriteError).errorClass).toBe('retryable')
      })

      it('replace rollback leaves prior contents (live)', async () => {
        const table = freshTable()
        const dest = await connector(table)
        await dest.prepare('t', schema, MERGE)
        await dest.writeBatch('t', [env('a1', { n: 1, s: 'x' }, 1)], MERGE)
        await dest.prepare('t', schema, REPLACE)
        await dest.writeBatch('t', [env('b1', { n: 2, s: 'y' }, 2)], REPLACE)
        await dest.finish?.('rollback')
        const rows = await admin.query(`SELECT ${f.q(KEY_COLUMN)} AS k FROM ${f.q(table)}`)
        expect(rows.map((r) => r['k'])).toEqual(['a1'])
      })

      it('replace: a failing batch rolls back to its savepoint, later batches still land', async () => {
        const table = freshTable()
        const dest = await connector(table)
        await dest.prepare('t', schema, REPLACE)
        await dest.writeBatch('t', [env('g1', { n: 1, s: 'x' }, 1)], REPLACE)
        const err = await dest
          .writeBatch('t', [env('bad', { n: 'nope' }, 2)], REPLACE)
          .catch((e: unknown) => e)
        expect(err).toBeInstanceOf(DestinationWriteError)
        expect((err as DestinationWriteError).scope).toBe('row')
        await dest.writeBatch('t', [env('g2', { n: 3, s: 'z' }, 3)], REPLACE)
        await dest.finish?.('commit')
        const rows = await admin.query(
          `SELECT ${f.q(KEY_COLUMN)} AS k FROM ${f.q(table)} ORDER BY 1`,
        )
        expect(rows.map((r) => r['k'])).toEqual(['g1', 'g2'])
      })

      it('merge on payload keys upserts, and diff creates then recognises the unique index', async () => {
        const table = freshTable()
        const disp: WriteDisposition = { mode: 'merge', keys: ['n'] }
        const dest = await connector(table)
        await dest.prepare('t', schema, disp)
        await dest.writeBatch('t', [env('k1', { n: 1, s: 'a' }, 1)], disp)
        await dest.writeBatch('t', [env('k2', { n: 1, s: 'b' }, 2)], disp)
        const rows = await admin.query(`SELECT ${f.q(KEY_COLUMN)} AS k, s FROM ${f.q(table)}`)
        expect(rows).toEqual([{ k: 'k2', s: 'b' }])
        expect((await dest.diff('t', schema, disp)).statements).toEqual([])
      })

      it('dry-run DDL equals applied DDL: diff, execute manually, re-diff empty', async () => {
        const table = freshTable()
        const keyType = f.name === 'postgres' ? 'text' : 'varchar(255)'
        await admin.exec(
          `CREATE TABLE ${f.q(table)} (${f.q(KEY_COLUMN)} ${keyType} PRIMARY KEY, n bigint, extra bigint)`,
        )
        const wide: JsonSchema = {
          type: 'object',
          properties: { n: { type: 'number' }, s: { type: 'string' } },
        }
        const disp: WriteDisposition = { mode: 'merge', keys: ['n'] }
        const dest = await connector(table)
        const diff = await dest.diff('t', wide, disp)
        expect(diff.createTable).toBe(false)
        expect(diff.addColumns.map((c) => c.name)).toEqual(['s'])
        expect(diff.alterColumns.map((c) => c.name)).toEqual(['n'])
        expect(diff.extraColumns).toEqual(['extra'])
        expect(diff.statements.length).toBe(3) // add, alter, unique index
        for (const stmt of diff.statements) await admin.exec(stmt)
        const again = await dest.diff('t', wide, disp)
        expect(again.statements).toEqual([])
        expect(again.addColumns).toEqual([])
        expect(again.alterColumns).toEqual([])
      })

      it('timestamp column: date-time schema maps to a timestamp type; unparseable value is row-scope', async () => {
        const table = freshTable()
        const tsSchema: JsonSchema = {
          type: 'object',
          properties: { at: { type: 'string', format: 'date-time' } },
        }
        const dest = await connector(table)
        await dest.prepare('t', tsSchema, APPEND)
        const cols = await admin.query(
          `SELECT data_type AS dt FROM information_schema.columns WHERE table_name = '${table}' AND column_name = 'at'`,
        )
        expect(String(cols[0]?.['dt'] ?? cols[0]?.['DATA_TYPE']).toLowerCase()).toBe(
          f.timestampType,
        )
        if (f.name === 'mysql') {
          const p = await admin.query(
            `SELECT datetime_precision AS p FROM information_schema.columns WHERE table_name = '${table}' AND column_name = 'at'`,
          )
          expect(Number(p[0]?.['p'] ?? p[0]?.['DATETIME_PRECISION'])).toBe(6)
        }
        await dest.writeBatch('t', [env('t1', { at: '2026-03-04T05:06:07.123Z' }, 1)], APPEND)
        const err = await dest
          .writeBatch('t', [env('t2', { at: 'not a date' }, 2)], APPEND)
          .catch((e: unknown) => e)
        expect(err).toBeInstanceOf(DestinationWriteError)
        expect((err as DestinationWriteError).scope).toBe('row')
        expect(await dest.count('t')).toBe(1)
      })

      it('unique index with INCLUDE columns counts by key columns only (pg >= 11)', async () => {
        if (f.name !== 'postgres') return
        const v = await admin.query('SHOW server_version_num')
        if (Number(v[0]?.['server_version_num']) < 110000) return // re-run on postgres:16
        const table = freshTable()
        await admin.exec(
          `CREATE TABLE ${f.q(table)} (${f.q(KEY_COLUMN)} text PRIMARY KEY, n bigint, s text)`,
        )
        await admin.exec(`CREATE UNIQUE INDEX ${table}_u ON ${f.q(table)} (n) INCLUDE (s)`)
        const dest = await connector(table)
        expect((await dest.diff('t', schema, { mode: 'merge', keys: ['n'] })).statements).toEqual(
          [],
        )
        expect(
          (await dest.diff('t', schema, { mode: 'merge', keys: ['n', 's'] })).statements.length,
        ).toBe(1)
      })

      it('merge on an existing unbounded text column prepares and upserts', async () => {
        // MySQL refuses an unbounded text column in a key (1170); the planner narrows it.
        const table = freshTable()
        const keyType = f.name === 'mysql' ? 'varchar(255)' : 'text'
        const textType = f.name === 'mysql' ? 'longtext' : 'text'
        await admin.exec(
          `CREATE TABLE ${f.q(table)} (${f.q(KEY_COLUMN)} ${keyType} PRIMARY KEY, ` +
            `s ${textType}, n bigint)`,
        )
        const dest = await connector(table)
        const onS: WriteDisposition = { mode: 'merge', keys: ['s'] }
        await dest.prepare('t', schema, onS)
        await dest.writeBatch('t', [env('k1', { n: 1, s: 'inv-1' }, 1)], onS)
        // same merge key, different receipt number: one row, updated
        await dest.writeBatch('t', [env('k2', { n: 2, s: 'inv-1' }, 2)], onS)
        await dest.finish?.('commit')
        const rows = await admin.query(`SELECT s, n FROM ${f.q(table)}`)
        expect(rows.map(normalise)).toEqual([{ s: 'inv-1', n: 2 }])
      })

      it('close() without finish() rolls back an open replace tx and resolves', async () => {
        const table = freshTable()
        const dest = await connector(table)
        await dest.prepare('t', schema, MERGE)
        await dest.writeBatch('t', [env('a1', { n: 1, s: 'x' }, 1)], MERGE)
        await dest.prepare('t', schema, REPLACE)
        await dest.writeBatch('t', [env('b1', { n: 2, s: 'y' }, 2)], REPLACE)
        await dest.close?.()
        const rows = await admin.query(`SELECT ${f.q(KEY_COLUMN)} AS k FROM ${f.q(table)}`)
        expect(rows.map((r) => r['k'])).toEqual(['a1'])
      })

      it('merge on a payload key: two rows with the same key in one batch keep the last', async () => {
        const table = freshTable()
        const disp: WriteDisposition = { mode: 'merge', keys: ['n'] }
        const dest = await connector(table)
        await dest.prepare('t', schema, disp)
        const r = await dest.writeBatch(
          't',
          [env('k1', { n: 1, s: 'a' }, 1), env('k2', { n: 1, s: 'b' }, 2)],
          disp,
        )
        expect(r.written).toBe(2) // input rows, not distinct rows
        const rows = await admin.query(`SELECT ${f.q(KEY_COLUMN)} AS k, s FROM ${f.q(table)}`)
        expect(rows).toEqual([{ k: 'k2', s: 'b' }])
      })

      it('timestamps need a zone and a string; mysql booleans must be booleans', async () => {
        const table = freshTable()
        const s: JsonSchema = {
          type: 'object',
          properties: { at: { type: 'string', format: 'date-time' }, b: { type: 'boolean' } },
        }
        const dest = await connector(table)
        await dest.prepare('t', s, APPEND)
        const bad: JsonObject[] = [
          { at: '2026-03-04T05:06:07' },
          { at: 12345 },
          ...(f.name === 'mysql' ? [{ b: 'yes' }] : []),
        ]
        for (const [i, payload] of bad.entries()) {
          const err = await dest
            .writeBatch('t', [env(`x${i}`, payload, i)], APPEND)
            .catch((e: unknown) => e)
          expect(err).toBeInstanceOf(DestinationWriteError)
          expect((err as DestinationWriteError).scope).toBe('row')
        }
        await dest.writeBatch('t', [env('ok', { at: '2026-03-04T05:06:07+02:00' }, 9)], APPEND)
        expect(await dest.count('t')).toBe(1)
      })

      it('json and boolean values round-trip', async () => {
        const table = freshTable()
        const s: JsonSchema = {
          type: 'object',
          properties: { j: { type: 'object' }, b: { type: 'boolean' }, miss: { type: 'string' } },
        }
        const dest = await connector(table)
        await dest.prepare('t', s, MERGE)
        await dest.writeBatch('t', [env('r1', { j: { a: [1, 2] }, b: true }, 1)], MERGE)
        const rows = await admin.query(`SELECT j, b, miss FROM ${f.q(table)}`)
        const j = rows[0]?.['j']
        expect(typeof j === 'string' ? JSON.parse(j) : j).toEqual({ a: [1, 2] })
        expect(Number(rows[0]?.['b'])).toBe(1)
        expect(rows[0]?.['miss']).toBeNull()
      })
    })
  })
}

describe('sql destination config (no docker)', () => {
  it('mysql DSN query parameters are rejected, not dropped', () => {
    expect(() =>
      mysqlEngine.create(
        { connection: 'mysql://u:p@h/db?ssl=true', table: 't' },
        makeEngineContext(),
      ),
    ).toThrow(DestinationConfigError)
  })

  it('merge keys mixing KEY_COLUMN with a payload column are refused before connecting', async () => {
    // Postgres would raise "no unique or exclusion constraint matching the ON CONFLICT
    // specification"; MySQL would ignore the list and merge on the primary key instead.
    for (const [mod, dsn] of [
      [postgresEngine, 'postgres://u:p@127.0.0.1:1/db'],
      [mysqlEngine, 'mysql://u:p@127.0.0.1:1/db'],
    ] as const) {
      const d = await mod.create({ connection: dsn, table: 't' }, makeEngineContext())
      await expect(d.diff('t', schema, { mode: 'merge', keys: [KEY_COLUMN, 'n'] })).rejects.toThrow(
        DestinationConfigError,
      )
      await d.close?.()
    }
  })

  it('malformed DSN throws DestinationConfigError without connecting', async () => {
    const ctx = makeEngineContext()
    await expect(
      Promise.resolve().then(() =>
        postgresEngine.create({ connection: 'mysql://h/db', table: 't' }, ctx),
      ),
    ).rejects.toBeInstanceOf(DestinationConfigError)
    await expect(
      Promise.resolve().then(() =>
        mysqlEngine.create({ connection: 'not a dsn', table: 't' }, ctx),
      ),
    ).rejects.toBeInstanceOf(DestinationConfigError)
    await expect(
      Promise.resolve().then(() =>
        postgresEngine.create({ connection: 'postgres://h/db', table: 'a.b.c' }, ctx),
      ),
    ).rejects.toBeInstanceOf(DestinationConfigError)
  })
})
