import type {
  EngineContext,
  JsonObject,
  SourceBatch,
  SourceEngine,
  SourceEngineModule,
  StreamDescriptor,
} from '@portara-io/core'

import { contentHashKey, naturalKey } from '@portara-io/core'
import { makeEngineContext } from '@portara-io/testkit'
import { sql } from 'kysely'
import { createConnection } from 'mysql2/promise'
import { mkdtempSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg_ from 'pg'
import { afterAll, beforeAll, expect, it } from 'vitest'

import { connectSource } from '../src/connect.js'
import {
  mysqlDialect,
  mysqlSourceEngine,
  postgresDialect,
  postgresSourceEngine,
  type SqlDialect,
} from '../src/index.js'
import {
  SqlSourceConfigError,
  SqlSourceReadError,
  type SqlSourceConfig,
} from '../src/source-plan.js'
import { openReadSession } from '../src/source.js'
import { maybe, mysqlFlavour, pgFlavour, type Admin } from './flavours.js'

const flavours = [
  { flavour: pgFlavour, dialect: postgresDialect, mod: postgresSourceEngine },
  { flavour: mysqlFlavour, dialect: mysqlDialect, mod: mysqlSourceEngine },
] satisfies {
  flavour: typeof pgFlavour
  dialect: SqlDialect
  mod: SourceEngineModule<SqlSourceConfig>
}[]

const PgClient = pg_.Client
const NOW = new Date('2026-11-08T10:00:00.000Z')
const TABLES = [
  't_pk',
  't_tie',
  't_ts',
  'Order',
  't_nopk',
  't_nopk_c',
  'w_log',
  't_big',
  't_big2',
  't_dec',
  't_float',
  't_bin',
  't_ov',
  't_nullc',
]

for (const { flavour: f, dialect, mod } of flavours) {
  maybe(`${f.name} source read()`, () => {
    let url = ''
    let admin: Admin
    let stop: () => Promise<void>
    const open: SourceEngine[] = []
    const pg = f.name === 'postgres'
    const ts6 = pg ? 'timestamp(6)' : 'datetime(6)'

    beforeAll(async () => {
      ;({ url, admin, stop } = await f.start())
      for (const t of TABLES) await admin.exec(`DROP TABLE IF EXISTS ${f.q(t)}`)
      await admin.exec(`CREATE TABLE t_pk (id int primary key, name text, updated_at ${ts6})`)
      const pkRows = Array.from({ length: 25 }, (_, i) => {
        const n = i + 1
        return `(${String(n)}, 'n${String(n)}', '2024-01-${String(n).padStart(2, '0')} 00:00:00')`
      })
      await admin.exec(`INSERT INTO t_pk VALUES ${pkRows.join(', ')}`)

      // A tie group: 15 rows sharing one cursor value across a page split.
      await admin.exec(`CREATE TABLE t_tie (ts ${ts6} not null, id int primary key)`)
      const tie = Array.from(
        { length: 15 },
        (_, i) => `('2024-03-01 12:00:00.123456', ${String(i + 1)})`,
      )
      await admin.exec(`INSERT INTO t_tie VALUES ${tie.join(', ')}`)

      // Distinct microsecond timestamps: the resume round-trip binds them back.
      await admin.exec(`CREATE TABLE t_ts (id int primary key, ts ${ts6} not null)`)
      const tsRows = Array.from(
        { length: 12 },
        (_, i) =>
          `(${String(i + 1)}, '2024-05-01 00:00:${String(i).padStart(2, '0')}.${String(100001 + i * 3)}')`,
      )
      await admin.exec(`INSERT INTO t_ts VALUES ${tsRows.join(', ')}`)

      await admin.exec(
        `CREATE TABLE ${f.q('Order')} (id int primary key, ${f.q('select')} varchar(20) not null)`,
      )
      await admin.exec(
        `INSERT INTO ${f.q('Order')} VALUES (1, 'b'), (2, 'a'), (3, 'c'), (4, 'a'), (5, 'b')`,
      )

      // No primary key; exact duplicates straddle the batchSize-3 page splits; NULLs included.
      await admin.exec('CREATE TABLE t_nopk (x int, y text)')
      await admin.exec(
        "INSERT INTO t_nopk VALUES (1,'a'),(1,'a'),(1,'a'),(1,'a'),(2,'b'),(2,'b'),(3,NULL),(NULL,'z'),(NULL,'z')",
      )
      await admin.exec('CREATE TABLE t_nopk_c (x int not null, y text)')
      await admin.exec(
        "INSERT INTO t_nopk_c VALUES (1,'a'),(1,'a'),(1,'a'),(1,'a'),(2,'b'),(2,'b'),(2,'c'),(3,'d')",
      )
      await admin.exec('CREATE TABLE w_log (n int)')

      // Values a double cannot tell apart: 2^53 + 1..5, and 20-digit decimals.
      await admin.exec('CREATE TABLE t_big (id bigint primary key, v text)')
      await admin.exec(
        `INSERT INTO t_big VALUES ${[3, 4, 5, 6, 7].map((n) => `(900719925474099${String(n)}, 'v${String(n)}')`).join(', ')}`,
      )
      // 2^53 and 2^53 + 1 are one double: a tuple boundary compared as doubles skips the second.
      await admin.exec('CREATE TABLE t_big2 (d bigint not null, id int primary key)')
      await admin.exec('INSERT INTO t_big2 VALUES (9007199254740992, 2), (9007199254740993, 1)')
      await admin.exec('CREATE TABLE t_dec (d decimal(25,0) primary key)')
      await admin.exec(
        `INSERT INTO t_dec VALUES ${[0, 1, 2, 3, 4].map((n) => `(1234567890123456789${String(n)})`).join(', ')}`,
      )
      await admin.exec(
        `CREATE TABLE t_float (id int primary key, f ${pg ? 'real' : 'float'} not null)`,
      )
      await admin.exec('INSERT INTO t_float VALUES (1, 0.1), (2, 0.2)')
      await admin.exec(`CREATE TABLE t_bin (b ${pg ? 'bytea' : 'varbinary(8)'} not null)`)
      await admin.exec(
        pg
          ? "INSERT INTO t_bin VALUES ('\\x7a'), ('\\x7b'), ('\\x7c')"
          : 'INSERT INTO t_bin VALUES (0x7a), (0x7b), (0x7c)',
      )
      // Twelve rows twenty minutes apart: an hour of overlap re-reads three of them.
      await admin.exec(`CREATE TABLE t_ov (id int primary key, ts ${ts6} not null)`)
      const ovRows = Array.from({ length: 12 }, (_, i) => {
        const m = i * 20
        const hh = String(Math.floor(m / 60)).padStart(2, '0')
        const mm = String(m % 60).padStart(2, '0')
        return `(${String(i + 1)}, '2024-06-01 ${hh}:${mm}:00')`
      })
      await admin.exec(`INSERT INTO t_ov VALUES ${ovRows.join(', ')}`)
      // Two rows NULL in the cursor column among five.
      await admin.exec(`CREATE TABLE t_nullc (id int primary key, ts ${ts6} null, v text)`)
      await admin.exec(
        "INSERT INTO t_nullc VALUES (1, '2024-07-01 00:00:00', 'a'), (2, NULL, 'b'), (3, '2024-07-03 00:00:00', 'c'), (4, NULL, 'd'), (5, '2024-07-05 00:00:00', 'e')",
      )
    })
    afterAll(async () => {
      for (const e of open) await e.close?.()
      for (const t of TABLES)
        await admin?.exec(`DROP TABLE IF EXISTS ${f.q(t)}`).catch(() => undefined)
      if (pg) await admin?.exec('DROP FUNCTION IF EXISTS write_it()').catch(() => undefined)
      await stop?.()
    })

    const engine = async (
      config: Omit<SqlSourceConfig, 'connection'>,
      ctx?: Partial<EngineContext>,
    ): Promise<SourceEngine> => {
      const e = await mod.create(
        { connection: url, ...config },
        { ...makeEngineContext({ runId: 'run-1', sourceId: 'src-1', now: () => NOW }), ...ctx },
      )
      open.push(e)
      return e
    }
    const readAll = async (
      config: Omit<SqlSourceConfig, 'connection'>,
      cursor?: SourceBatch['cursor'],
      ctx?: Partial<EngineContext>,
    ): Promise<{ stream: StreamDescriptor; batches: SourceBatch[] }> => {
      const e = await engine(config, ctx)
      const [stream] = await e.discover()
      const batches: SourceBatch[] = []
      for await (const b of e.read(stream as StreamDescriptor, cursor)) batches.push(b)
      return { stream: stream as StreamDescriptor, batches }
    }
    const rowsOf = (batches: SourceBatch[]) => batches.flatMap((b) => b.rows)
    const keysOf = (batches: SourceBatch[]) => rowsOf(batches).map((r) => r.meta.idempotencyKey)
    /** DDL on a fresh connection that gives up after 3s waiting for a lock. */
    const ddl = async (statement: string): Promise<void> => {
      if (pg) {
        const c = new PgClient({ connectionString: url })
        await c.connect()
        try {
          await c.query("SET lock_timeout = '3s'")
          await c.query(statement)
        } finally {
          await c.end()
        }
        return
      }
      const c = await createConnection(url)
      try {
        await c.query('SET SESSION lock_wait_timeout = 3')
        await c.query(statement)
      } finally {
        await c.end()
      }
    }

    it('pages a primary-key table: batches, ordinals, per-batch keyset cursors, natural keys', async () => {
      const { batches } = await readAll({ table: 't_pk', batchSize: 10 })
      expect(batches.map((b) => b.seq)).toEqual([0, 1, 2])
      expect(batches.map((b) => b.rows.length)).toEqual([10, 10, 5])
      expect(batches.map((b) => b.cursor)).toEqual([
        { kind: 'keyset', value: 10 },
        { kind: 'keyset', value: 20 },
        { kind: 'keyset', value: 25 },
      ])
      expect(new Set(batches.map((b) => b.batchId)).size).toBe(3)
      const rows = rowsOf(batches)
      expect(rows.map((r) => r.meta.ordinal)).toEqual(Array.from({ length: 25 }, (_, i) => i))
      expect(rows.map((r) => r.payload['id'])).toEqual(Array.from({ length: 25 }, (_, i) => i + 1))
      expect(rows[0]?.payload).toEqual({
        id: 1,
        name: 'n1',
        updated_at: '2024-01-01T00:00:00.000Z',
      })
      for (const b of batches)
        for (const r of b.rows) {
          expect(b.streamId).toBe('t_pk')
          expect(r.meta).toMatchObject({
            sourceId: 'src-1',
            streamId: 't_pk',
            runId: 'run-1',
            batchId: b.batchId,
            extractedAt: NOW.toISOString(),
          })
          expect(r.meta.idempotencyKey).toBe(naturalKey(r.payload, 't_pk', ['id']))
        }
      const keys = keysOf(batches)
      expect(new Set(keys).size).toBe(25)
      expect(keysOf((await readAll({ table: 't_pk', batchSize: 10 })).batches)).toEqual(keys)
    })

    it('a tie group split across pages is read whole: nothing lost, nothing doubled', async () => {
      const { batches } = await readAll({ table: 't_tie', cursorField: 'ts', batchSize: 10 })
      const ids = rowsOf(batches).map((r) => r.payload['id'])
      expect(ids).toEqual(Array.from({ length: 15 }, (_, i) => i + 1))
      expect(batches.map((b) => b.cursor)).toEqual([
        { kind: 'keyset', value: '2024-03-01T12:00:00.123456Z' },
        { kind: 'keyset', value: '2024-03-01T12:00:00.123456Z' },
      ])
    })

    it('a microsecond timestamp cursor resumes inclusively from its own emitted value', async () => {
      const full = await readAll({ table: 't_ts', cursorField: 'ts', batchSize: 5 })
      expect(rowsOf(full.batches)).toHaveLength(12)
      const cursor = full.batches[0]?.cursor
      expect(cursor).toEqual({ kind: 'keyset', value: '2024-05-01T00:00:04.100013Z' })
      // Bound back into `ts >= ?`: the boundary row (id 5) is re-read, nothing before it.
      const resumed = await readAll({ table: 't_ts', cursorField: 'ts', batchSize: 5 }, cursor)
      expect(rowsOf(resumed.batches).map((r) => r.payload['id'])).toEqual([
        5, 6, 7, 8, 9, 10, 11, 12,
      ])
      const fullKeys = keysOf(full.batches)
      expect(keysOf(resumed.batches)).toEqual(fullKeys.slice(4))
    })

    it('columns restrict the payload fields', async () => {
      const { batches } = await readAll({ table: 't_pk', columns: ['name', 'id'], batchSize: 10 })
      const rows = rowsOf(batches)
      expect(rows).toHaveLength(25)
      for (const r of rows) expect(Object.keys(r.payload).sort()).toEqual(['id', 'name'])
    })

    it('reads a table and cursor column named by reserved words end to end', async () => {
      const { batches } = await readAll({ table: 'Order', cursorField: 'select', batchSize: 2 })
      expect(rowsOf(batches).map((r) => [r.payload['select'], r.payload['id']])).toEqual([
        ['a', 2],
        ['a', 4],
        ['b', 1],
        ['b', 5],
        ['c', 3],
      ])
      expect(batches.at(-1)?.cursor).toEqual({ kind: 'keyset', value: 'c' })
      expect(batches.every((b) => b.streamId === 'Order')).toBe(true)
    })

    /** Every key is the content hash numbered by occurrence among identical payloads. */
    const expectOccurrenceKeys = (batches: SourceBatch[], stream: string): void => {
      const seen = new Map<string, number>()
      for (const r of rowsOf(batches)) {
        const base = JSON.stringify(r.payload)
        const n = seen.get(base) ?? 0
        seen.set(base, n + 1)
        expect(r.meta.idempotencyKey).toBe(contentHashKey(r.payload, stream, n))
      }
    }

    it('a table without a primary key: content-hash keys, duplicates numbered, reads identical', async () => {
      const { batches } = await readAll({ table: 't_nopk', batchSize: 3 })
      const payloads = rowsOf(batches).map((r) => r.payload)
      expect(payloads).toHaveLength(9)
      const count = (p: JsonObject): number =>
        payloads.filter((q) => JSON.stringify(q) === JSON.stringify(p)).length
      expect(count({ x: 1, y: 'a' })).toBe(4)
      expect(count({ x: 2, y: 'b' })).toBe(2)
      expect(count({ x: 3, y: null })).toBe(1)
      expect(count({ x: null, y: 'z' })).toBe(2)
      expect(batches.every((b) => b.cursor.kind === 'none')).toBe(true)
      expectOccurrenceKeys(batches, 't_nopk')
      const keys = keysOf(batches)
      expect(new Set(keys).size).toBe(9)
      expect(keysOf((await readAll({ table: 't_nopk', batchSize: 3 })).batches)).toEqual(keys)
    })

    it('a table without a primary key, with a cursor column: whole partitions, keyed per partition', async () => {
      const { batches } = await readAll({ table: 't_nopk_c', cursorField: 'x', batchSize: 3 })
      const rows = rowsOf(batches)
      expect(rows.map((r) => r.payload)).toEqual([
        { x: 1, y: 'a' },
        { x: 1, y: 'a' },
        { x: 1, y: 'a' },
        { x: 1, y: 'a' },
        { x: 2, y: 'b' },
        { x: 2, y: 'b' },
        { x: 2, y: 'c' },
        { x: 3, y: 'd' },
      ])
      expect(rows.map((r) => r.meta.ordinal)).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
      expect(batches.map((b) => b.cursor.value)).toEqual(
        batches.map((b) => b.rows.at(-1)?.payload['x']),
      )
      expectOccurrenceKeys(batches, 't_nopk_c')
      const again = await readAll({ table: 't_nopk_c', cursorField: 'x', batchSize: 3 })
      expect(keysOf(again.batches)).toEqual(keysOf(batches))
    })

    it('a query source with a non-unique cursor reads ties whole', async () => {
      const { batches } = await readAll({
        query: 'SELECT x, y FROM t_nopk_c',
        stream: 'q',
        cursorField: 'x',
        orderBy: ['y'],
        batchSize: 3,
      })
      expect(rowsOf(batches)).toHaveLength(8)
      expectOccurrenceKeys(batches, 'q')
    })

    it('integers above 2^53 page and resume exactly (no double-precision comparison)', async () => {
      const ids = [3, 4, 5, 6, 7].map((n) => `900719925474099${String(n)}`)
      const full = await readAll({ table: 't_big', batchSize: 2 })
      expect(rowsOf(full.batches).map((r) => r.payload['id'])).toEqual(ids)
      expect(full.batches.map((b) => b.cursor.value)).toEqual([ids[1], ids[3], ids[4]])
      const keys = keysOf(full.batches)
      expect(new Set(keys).size).toBe(5)
      expect(keysOf((await readAll({ table: 't_big', batchSize: 2 })).batches)).toEqual(keys)
      const resumed = await readAll({ table: 't_big', batchSize: 2 }, full.batches[0]?.cursor)
      expect(rowsOf(resumed.batches).map((r) => r.payload['id'])).toEqual(ids.slice(1))
      expect(keysOf(resumed.batches)).toEqual(keys.slice(1))
    })

    it('a wide integer cursor tied as doubles loses no row on the tuple path', async () => {
      const { batches } = await readAll({ table: 't_big2', cursorField: 'd', batchSize: 1 })
      expect(rowsOf(batches).map((r) => [r.payload['d'], r.payload['id']])).toEqual([
        ['9007199254740992', 2],
        ['9007199254740993', 1],
      ])
    })

    it('wide decimals beyond double precision page exactly', async () => {
      const ds = [0, 1, 2, 3, 4].map((n) => `1234567890123456789${String(n)}`)
      const { batches } = await readAll({ table: 't_dec', batchSize: 1 })
      expect(rowsOf(batches).map((r) => r.payload['d'])).toEqual(ds)
      const resumed = await readAll({ table: 't_dec', batchSize: 1 }, batches[2]?.cursor)
      expect(rowsOf(resumed.batches).map((r) => r.payload['d'])).toEqual(ds.slice(2))
    })

    it('refuses an approximate float as the cursor column, at discover and at read', async () => {
      const e = await engine({ table: 't_float', cursorField: 'f' })
      await expect(e.discover()).rejects.toThrow(SqlSourceConfigError)
      await expect(e.discover()).rejects.toThrow(/approximate float/)
      const read = async (): Promise<void> => {
        for await (const _ of e.read({ name: 't_float', supportsIncremental: true })) void _
      }
      await expect(read()).rejects.toThrow(SqlSourceConfigError)
      // As a payload column it is fine.
      expect(rowsOf((await readAll({ table: 't_float' })).batches)).toHaveLength(2)
    })

    it('a query paging on a binary column fails closed instead of looping or skipping', async () => {
      // A query is not introspected: the base64 payload value binds back as text, compares
      // below every stored byte, and the progress guard stops the read.
      await expect(
        readAll({ query: 'SELECT b FROM t_bin', stream: 'bin', cursorField: 'b', batchSize: 1 }),
      ).rejects.toThrow(SqlSourceReadError)
      await expect(
        readAll({ query: 'SELECT b FROM t_bin', stream: 'bin', cursorField: 'b', batchSize: 1 }),
      ).rejects.toThrow(/stopped advancing/)
      // The same column on a table is introspected and binds as bytes.
      const { batches } = await readAll({ table: 't_bin', cursorField: 'b', batchSize: 1 })
      expect(rowsOf(batches).map((r) => r.payload['b'])).toEqual(['eg==', 'ew==', 'fA=='])
    })

    it('the read session is a read-only transaction with the statement timeout set', async () => {
      const db = connectSource(dialect.id, url, makeEngineContext().logger)
      try {
        const session = await openReadSession(db, dialect, 4321)
        try {
          const timeout = pg
            ? await sql<{ v: string }>`SHOW statement_timeout`.execute(session.conn)
            : await sql<{ v: number }>`SELECT @@SESSION.max_execution_time AS v`.execute(
                session.conn,
              )
          const v = Object.values(timeout.rows[0] as object)[0] as unknown
          expect(String(v)).toBe(pg ? '4321ms' : '4321')
          await expect(sql`INSERT INTO w_log VALUES (1)`.execute(session.conn)).rejects.toThrow(
            /read-only transaction|READ ONLY transaction/,
          )
        } finally {
          await session.release()
        }
      } finally {
        await db.destroy()
      }
      expect(await admin.query('SELECT count(*) AS n FROM w_log')).toEqual([{ n: pg ? '0' : 0 }])
    })

    if (!pg)
      it('release resets max_execution_time: the pooled connection is clean for its next borrower', async () => {
        const db = connectSource(dialect.id, url, makeEngineContext().logger)
        try {
          const before = await sql<{ v: number }>`SELECT @@SESSION.max_execution_time AS v`.execute(
            db,
          )
          const session = await openReadSession(db, dialect, 4321)
          await session.release()
          // The pool holds exactly one connection, so this borrows the released one.
          const after = await sql<{ v: number }>`SELECT @@SESSION.max_execution_time AS v`.execute(
            db,
          )
          expect(after.rows[0]?.v).toBe(before.rows[0]?.v)
        } finally {
          await db.destroy()
        }
      })

    if (pg)
      it('a query that writes through the read session fails (end to end)', async () => {
        await admin.exec(
          'CREATE OR REPLACE FUNCTION write_it() RETURNS int AS $$ INSERT INTO w_log VALUES (1) RETURNING 1 $$ LANGUAGE sql VOLATILE',
        )
        await expect(
          readAll({ query: 'SELECT write_it() AS w, 1 AS id', stream: 'w', orderBy: ['id'] }),
        ).rejects.toThrow(/read-only transaction/)
        const idle = await admin.query(
          "SELECT count(*) AS n FROM pg_stat_activity WHERE state LIKE 'idle in transaction%'",
        )
        expect(Number(idle[0]?.['n'])).toBe(0)
        expect(await admin.query('SELECT count(*) AS n FROM w_log')).toEqual([{ n: '0' }])
      })

    it('an abandoned read ends its transaction (finally releases the session)', async () => {
      const e = await engine({ table: 't_pk', batchSize: 5 })
      const [stream] = await e.discover()
      for await (const b of e.read(stream as StreamDescriptor)) {
        expect(b.rows).toHaveLength(5)
        break
      }
      // An open transaction that read t_pk holds a lock that blocks DDL on it: first prove the
      // probe sees one, then that the abandoned read left none.
      const db = connectSource(dialect.id, url, makeEngineContext().logger)
      const held = await openReadSession(db, dialect, 60_000)
      try {
        await sql`SELECT id FROM t_pk LIMIT 1`.execute(held.conn)
        await expect(ddl('ALTER TABLE t_pk ADD COLUMN probe int')).rejects.toThrow(/lock/i)
      } finally {
        await held.release()
        await db.destroy()
      }
      await expect(ddl('ALTER TABLE t_pk ADD COLUMN probe int')).resolves.toBeUndefined()
      await ddl('ALTER TABLE t_pk DROP COLUMN probe')
    })

    it('resume law: a resumed read re-reads its boundary row with the same key, loses nothing', async () => {
      const full = await readAll({ table: 't_pk', batchSize: 10 })
      expect(full.batches).toHaveLength(3)
      const fullKeys = keysOf(full.batches)
      const cursor = full.batches[0]?.cursor
      expect(cursor).toEqual({ kind: 'keyset', value: 10 })
      const resumed = await readAll({ table: 't_pk', batchSize: 10 }, cursor)
      const resumedKeys = keysOf(resumed.batches)
      // A subset of the full read's keys, a superset of everything after the checkpoint.
      expect(resumedKeys.every((k) => fullKeys.includes(k))).toBe(true)
      for (const k of keysOf(full.batches.slice(1))) expect(resumedKeys).toContain(k)
      // The boundary row (id = batch 0's cursor) reappears, keyed as before.
      const boundary = (rows: SourceBatch['rows']) => rows.find((r) => r.payload['id'] === 10)
      const before = boundary(rowsOf(full.batches))
      const again = boundary(rowsOf(resumed.batches))
      expect(again).toBeDefined()
      expect(again?.meta.idempotencyKey).toBe(before?.meta.idempotencyKey)
    })

    it('overlap re-reads the rows within the window before a timestamp cursor', async () => {
      const config = { table: 't_ov', cursorField: 'ts', batchSize: 4 }
      const full = await readAll(config)
      expect(full.batches.map((b) => b.rows.length)).toEqual([4, 4, 4])
      const cursor = full.batches[1]?.cursor // row 8, 02:20
      const ids = (b: SourceBatch[]) => rowsOf(b).map((r) => r.payload['id'])
      expect(ids((await readAll(config, cursor)).batches)).toEqual([8, 9, 10, 11, 12])
      // An hour back from 02:20 is 01:20: rows 5..7 are re-read too, with their own keys.
      const overlapped = await readAll({ ...config, incremental: { overlap: '1h' } }, cursor)
      expect(ids(overlapped.batches)).toEqual([5, 6, 7, 8, 9, 10, 11, 12])
      expect(keysOf(overlapped.batches)).toEqual(keysOf(full.batches).slice(4))
      const days = await readAll({ ...config, incremental: { overlapDays: 1 } }, cursor)
      expect(ids(days.batches)).toHaveLength(12)
      // On a numeric cursor column an overlap has no meaning: the resume is unchanged.
      const pk = await readAll({ table: 't_pk', batchSize: 10 })
      const numeric = await readAll(
        { table: 't_pk', batchSize: 10, incremental: { overlap: '1h' } },
        pk.batches[0]?.cursor,
      )
      expect(ids(numeric.batches)).toEqual(Array.from({ length: 16 }, (_, i) => i + 10))
    })

    it('incremental.start drops older rows; the end cursor is the last row read', async () => {
      const config = {
        table: 't_pk',
        batchSize: 4,
        incremental: { cursorField: 'updated_at', start: '2024-01-20' },
      }
      const { batches } = await readAll(config)
      const rows = rowsOf(batches)
      expect(rows.map((r) => r.payload['id'])).toEqual([20, 21, 22, 23, 24, 25])
      expect(batches.at(-1)?.cursor).toEqual({
        kind: 'keyset',
        value: rows.at(-1)?.payload['updated_at'],
      })
      // A resumed cursor past the start wins; one before it is lifted to the start.
      const ids = (b: SourceBatch[]) => rowsOf(b).map((r) => r.payload['id'])
      const past = await readAll(config, { kind: 'keyset', value: '2024-01-23T00:00:00.000Z' })
      expect(ids(past.batches)).toEqual([23, 24, 25])
      const early = await readAll(config, { kind: 'keyset', value: '2024-01-02T00:00:00.000Z' })
      expect(ids(early.batches)).toEqual([20, 21, 22, 23, 24, 25])
      // A timestamp start works the same.
      const ts = await readAll({
        ...config,
        incremental: { cursorField: 'updated_at', start: '2024-01-24T00:00:00Z' },
      })
      expect(ids(ts.batches)).toEqual([24, 25])
    })

    it('incremental.start on a non-temporal cursor column is a configuration error', async () => {
      await expect(
        readAll({ table: 't_pk', incremental: { start: '2024-01-20' } }),
      ).rejects.toThrow(SqlSourceConfigError)
      await expect(
        readAll({ table: 't_pk', incremental: { start: '2024-01-20' } }),
      ).rejects.toThrow(/"id" is not one/)
    })

    it('a query source refuses a date incremental.start over a numeric resumed cursor', async () => {
      const config = {
        query: 'SELECT id, name FROM t_pk',
        stream: 'q',
        cursorField: 'id',
        incremental: { start: '2024-01-20' },
      }
      await expect(readAll(config, { kind: 'keyset', value: 5 })).rejects.toThrow(
        SqlSourceConfigError,
      )
      await expect(readAll(config, { kind: 'keyset', value: 5 })).rejects.toThrow(
        /resumed cursor on "id" is a number/,
      )
    })

    /** A fresh work directory, and the rejects file a read of `stream` writes in it. */
    const rejectsAt = (stream: string): { workDir: string; path: string } => {
      const workDir = mkdtempSync(join(tmpdir(), 'portara-sql-rejects-'))
      return { workDir, path: join(workDir, 'rejects', 'run-1', `${stream}.ndjson`) }
    }
    const linesOf = async (path: string): Promise<unknown[]> =>
      (await readFile(path, 'utf8'))
        .trimEnd()
        .split('\n')
        .map((l) => JSON.parse(l) as unknown)
    const nullRejects = (stream: string): unknown[] => [
      { stream, reason: 'NULL in cursor column "ts"', raw: { id: 2, ts: null, v: 'b' } },
      { stream, reason: 'NULL in cursor column "ts"', raw: { id: 4, ts: null, v: 'd' } },
    ]

    it('NULL cursor rows fail the read by default, after landing in the rejects file', async () => {
      const { workDir, path } = rejectsAt('t_nullc')
      const batches: SourceBatch[] = []
      let error: unknown
      try {
        const e = await engine({ table: 't_nullc', cursorField: 'ts', batchSize: 2 }, { workDir })
        const [stream] = await e.discover()
        for await (const b of e.read(stream as StreamDescriptor)) batches.push(b)
      } catch (err) {
        error = err
      }
      expect(error).toBeInstanceOf(SqlSourceReadError)
      expect((error as Error).message).toMatch(/2 rows? .*NULL in cursor column "ts"/)
      expect((error as Error).message).toContain(path)
      // The probe runs before page 1: nothing was emitted.
      expect(batches).toEqual([])
      expect(await linesOf(path)).toEqual(nullRejects('t_nullc'))
    })

    it("onError 'reject': NULL cursor rows are set aside every run, the rest is read", async () => {
      for (let run = 0; run < 2; run++) {
        const { workDir, path } = rejectsAt('t_nullc')
        const warnings: { msg: string; fields: JsonObject | undefined }[] = []
        const logger = {
          ...makeEngineContext().logger,
          warn: (msg: string, fields?: JsonObject) => warnings.push({ msg, fields }),
        }
        const { batches } = await readAll(
          { table: 't_nullc', cursorField: 'ts', batchSize: 2, onError: 'reject' },
          undefined,
          { workDir, logger },
        )
        expect(rowsOf(batches).map((r) => r.payload['id'])).toEqual([1, 3, 5])
        // Every run probes and records them again, until they are fixed at the source.
        expect(await linesOf(path)).toEqual(nullRejects('t_nullc'))
        expect(warnings).toHaveLength(1)
        expect(warnings[0]?.fields).toMatchObject({ count: 2, path })
      }
    })

    it('a query source is probed for NULL cursor rows too', async () => {
      const { workDir, path } = rejectsAt('qn')
      const { batches } = await readAll(
        {
          query: 'SELECT id, ts, v FROM t_nullc',
          stream: 'qn',
          cursorField: 'ts',
          orderBy: ['id'],
          onError: 'reject',
        },
        undefined,
        { workDir },
      )
      expect(rowsOf(batches).map((r) => r.payload['id'])).toEqual([1, 3, 5])
      expect(await linesOf(path)).toEqual(nullRejects('qn'))
    })

    it('more NULL cursor rows than maxRejects fail the read even under reject', async () => {
      const { workDir } = rejectsAt('t_nullc')
      const config = {
        table: 't_nullc',
        cursorField: 'ts',
        onError: 'reject',
        maxRejects: 1,
      } as const
      await expect(readAll(config, undefined, { workDir })).rejects.toThrow(SqlSourceReadError)
      await expect(readAll(config, undefined, { workDir })).rejects.toThrow(/maxRejects 1/)
      // At the limit, the read goes through.
      const { batches } = await readAll({ ...config, maxRejects: 2 }, undefined, { workDir })
      expect(rowsOf(batches)).toHaveLength(3)
    })

    it('a statement past statementTimeoutMs fails the read, classified, instead of hanging', async () => {
      const started = Date.now()
      // Both flavours provoke it: pg cancels pg_sleep (57014); mysql's max_execution_time
      // interrupts SLEEP() in a read-only SELECT (ER_QUERY_TIMEOUT, 3024).
      const query = `SELECT ${pg ? 'pg_sleep(5)' : 'SLEEP(5)'} AS s, 1 AS id`
      const read = readAll({ query, stream: 'slow', orderBy: ['id'], statementTimeoutMs: 1 })
      await expect(read).rejects.toThrow(SqlSourceReadError)
      await expect(read).rejects.toThrow(/statement timeout|statementTimeoutMs/)
      expect(Date.now() - started).toBeLessThan(4000)
    })
  })
}
