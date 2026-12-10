import type { SourceEngineModule } from '@portara-io/core'

import { collectNdjson, writeSourceToNdjson } from '@portara-io/core'
import { expectGolden, makeEngineContext } from '@portara-io/testkit'
import { join } from 'node:path'
import { afterAll, beforeAll, it } from 'vitest'

import { mysqlSourceEngine, postgresSourceEngine } from '../src/index.js'
import { type SqlSourceConfig } from '../src/source-plan.js'
import { maybe, mysqlFlavour, pgFlavour, type Admin } from './flavours.js'

const flavours = [
  { flavour: pgFlavour, mod: postgresSourceEngine },
  { flavour: mysqlFlavour, mod: mysqlSourceEngine },
] satisfies { flavour: typeof pgFlavour; mod: SourceEngineModule<SqlSourceConfig> }[]

for (const { flavour: f, mod } of flavours) {
  maybe(`${f.name} source golden`, () => {
    let url = ''
    let admin: Admin | undefined
    let stop: (() => Promise<void>) | undefined
    const pg = f.name === 'postgres'

    // Fully deterministic: explicit ids, timestamps and literals, no defaults or now().
    // Pins the Task 3 normalization: int8 above 2^53 -> string, numeric '12.50' -> 12.5,
    // timestamp -> ISO-8601, NULL preserved, bytea/BLOB -> base64.
    beforeAll(async () => {
      ;({ url, admin, stop } = await f.start())
      await admin.exec('DROP TABLE IF EXISTS g_src')
      await admin.exec(
        `CREATE TABLE g_src (id int primary key, big bigint not null, amount numeric(10,2) not null, ` +
          `booked_at ${pg ? 'timestamp(6)' : 'datetime(6)'} not null, note text null, ` +
          `data ${pg ? 'bytea' : 'blob'} null)`,
      )
      const bin = (hex: string) => (pg ? `'\\x${hex}'` : `0x${hex}`)
      await admin.exec(
        'INSERT INTO g_src VALUES ' +
          [
            `(1, 9007199254740993, 12.50, '2024-03-01 09:15:00.123456', 'first', ${bin('00ff10')})`,
            `(2, 42, 0.05, '2024-03-02 23:59:59', NULL, ${bin('68656c6c6f')})`,
            `(3, -9007199254740993, 1000000.00, '2024-03-03 00:00:00', 'third', NULL)`,
          ].join(', '),
      )
    })
    afterAll(async () => {
      await admin?.exec('DROP TABLE IF EXISTS g_src').catch(() => undefined)
      await stop?.()
    })

    it('pins rows, keys and the end cursor', async () => {
      const ctx = makeEngineContext({
        runId: '01JSQLGOLDEN0000000000000',
        sourceId: `${f.name}-golden`,
        now: () => new Date('2026-11-08T10:00:00Z'),
      })
      const engine = await mod.create(
        { connection: url, table: 'g_src', cursorField: 'booked_at', batchSize: 2 },
        ctx,
      )
      try {
        const [stream] = await engine.discover()
        const path = join(ctx.workDir, 'out.ndjson')
        await writeSourceToNdjson(engine, stream!, ctx, path)
        const back = await collectNdjson(path)
        await expectGolden(
          {
            stream: stream!,
            rows: back.rows.map((r) => ({ payload: r.payload, key: r.meta.idempotencyKey })),
            cursor: back.end?.cursor,
          },
          `test/golden/${f.name}-source.json`,
        )
      } finally {
        await engine.close?.()
      }
    })
  })
}
