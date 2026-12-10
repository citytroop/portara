import type { SourceBatch, SourceEngineModule } from '@portara-io/core'

import { contentHashKey } from '@portara-io/core'
import { makeEngineContext, sourceEngineContract } from '@portara-io/testkit'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { mysqlSourceEngine, postgresSourceEngine } from '../src/index.js'
import { type SqlSourceConfig } from '../src/source-plan.js'
import { maybe, mysqlFlavour, pgFlavour, type Admin } from './flavours.js'

const flavours = [
  { flavour: pgFlavour, mod: postgresSourceEngine },
  { flavour: mysqlFlavour, mod: mysqlSourceEngine },
] satisfies { flavour: typeof pgFlavour; mod: SourceEngineModule<SqlSourceConfig> }[]

const TABLES = ['c_pk', 'c_nopk']

for (const { flavour: f, mod } of flavours) {
  maybe(`${f.name} source contract`, () => {
    let url = ''
    let admin: Admin | undefined
    let stop: (() => Promise<void>) | undefined
    const ts6 = f.name === 'postgres' ? 'timestamp(6)' : 'datetime(6)'

    // The seeded tables are the shared fixture: the suite reads them many times, never writes.
    beforeAll(async () => {
      ;({ url, admin, stop } = await f.start())
      for (const t of TABLES) await admin.exec(`DROP TABLE IF EXISTS ${t}`)
      // Primary-key table with a cursor column: 7 rows, batchSize 3 -> 3 batches.
      await admin.exec(
        `CREATE TABLE c_pk (id int primary key, name text, updated_at ${ts6} not null)`,
      )
      const pkRows = Array.from({ length: 7 }, (_, i) => {
        const n = String(i + 1)
        return `(${n}, 'n${n}', '2024-02-0${n} 08:00:00')`
      })
      await admin.exec(`INSERT INTO c_pk VALUES ${pkRows.join(', ')}`)
      // No primary key: exact duplicates straddle the batchSize-2 page splits, so the
      // keys come from contentHashKey occurrence counters over cursor-stable partitions.
      await admin.exec('CREATE TABLE c_nopk (x int not null, y text)')
      await admin.exec(
        "INSERT INTO c_nopk VALUES (1,'a'),(1,'a'),(1,'a'),(2,'b'),(2,'b'),(3,'c'),(4,NULL)",
      )
    })
    afterAll(async () => {
      for (const t of TABLES) await admin?.exec(`DROP TABLE IF EXISTS ${t}`).catch(() => undefined)
      await stop?.()
    })

    const batchesOf = async (config: Omit<SqlSourceConfig, 'connection'>) => {
      const e = await mod.create({ connection: url, ...config }, makeEngineContext({}))
      try {
        const [stream] = await e.discover()
        const out: SourceBatch[] = []
        for await (const b of e.read(stream!)) out.push(b)
        return { stream: stream!, batches: out }
      } finally {
        await e.close?.()
      }
    }

    // Guards the fixture, not the engine: the suite's resume test skips a stream
    // with fewer than two batches or one that is not incremental.
    it('fixture: both tables are incremental and read in several batches', async () => {
      for (const [config, batches] of [
        [{ table: 'c_pk', cursorField: 'updated_at', batchSize: 3 }, 3],
        [{ table: 'c_nopk', cursorField: 'x', batchSize: 2 }, 2],
      ] as const) {
        const r = await batchesOf(config)
        expect(r.stream.supportsIncremental).toBe(true)
        expect(r.batches.filter((b) => b.rows.length > 0).length).toBeGreaterThanOrEqual(batches)
      }
    })

    it('fixture: exact duplicates in the no-PK table get occurrence keys', async () => {
      const { batches } = await batchesOf({ table: 'c_nopk', cursorField: 'x', batchSize: 2 })
      const rows = batches.flatMap((b) => b.rows)
      expect(rows).toHaveLength(7)
      const seen = new Map<string, number>()
      for (const r of rows) {
        const canon = JSON.stringify(r.payload)
        const n = seen.get(canon) ?? 0
        seen.set(canon, n + 1)
        expect(r.meta.idempotencyKey).toBe(contentHashKey(r.payload, 'c_nopk', n))
      }
      expect(seen.get(JSON.stringify({ x: 1, y: 'a' }))).toBe(3)
    })

    describe('primary-key table', () => {
      sourceEngineContract({ describe, it, expect }, () => ({
        module: mod as SourceEngineModule<unknown>,
        config: { connection: url, table: 'c_pk', cursorField: 'updated_at', batchSize: 3 },
        expectedStreams: ['c_pk'],
      }))
    })

    describe('no-primary-key table', () => {
      sourceEngineContract({ describe, it, expect }, () => ({
        module: mod as SourceEngineModule<unknown>,
        config: { connection: url, table: 'c_nopk', cursorField: 'x', batchSize: 2 },
        expectedStreams: ['c_nopk'],
      }))
    })
  })
}
