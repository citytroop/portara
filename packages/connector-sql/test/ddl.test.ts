import { DestinationConfigError, type JsonSchema, type WriteDisposition } from '@portara-io/core'
import { describe, expect, it } from 'vitest'

import {
  mergeIndexName,
  mysqlDialect,
  mysqlManifest,
  parseTable,
  postgresDialect,
  postgresManifest,
  renderDiff,
} from '../src/index.js'

const merge: WriteDisposition = { mode: 'merge', keys: ['_portara_key'] }
const schemaOf = (props: Record<string, JsonSchema>): JsonSchema => ({
  type: 'object',
  properties: props,
})

describe('renderDiff', () => {
  it('create table: pg text PK, mysql varchar(255) PK', () => {
    const schema = schemaOf({ n: { type: 'integer' }, s: { type: 'string' } })
    const pg = renderDiff({
      dialect: postgresDialect,
      ref: parseTable('public.tx'),
      schema,
      disposition: merge,
    })
    expect(pg.createTable).toBe(true)
    expect(pg.statements).toEqual([
      'CREATE TABLE "public"."tx" ("_portara_key" text PRIMARY KEY, "n" bigint, "s" text)',
    ])
    const my = renderDiff({
      dialect: mysqlDialect,
      ref: parseTable('tx'),
      schema,
      disposition: merge,
    })
    expect(my.statements).toEqual([
      'CREATE TABLE `tx` (`_portara_key` varchar(255) PRIMARY KEY, `n` bigint, `s` longtext)',
    ])
  })

  it('create table maps every kind', () => {
    const schema = schemaOf({
      b: { type: 'boolean' },
      f: { type: 'number' },
      t: { type: 'string', format: 'date-time' },
      j: { type: ['object', 'array'] },
    })
    const disposition: WriteDisposition = { mode: 'append' }
    expect(
      renderDiff({ dialect: postgresDialect, ref: { table: 'x' }, schema, disposition }).statements,
    ).toEqual([
      'CREATE TABLE "x" ("_portara_key" text PRIMARY KEY, "b" boolean, "f" double precision, "t" timestamptz, "j" jsonb)',
    ])
    expect(
      renderDiff({ dialect: mysqlDialect, ref: { table: 'x' }, schema, disposition }).statements,
    ).toEqual([
      'CREATE TABLE `x` (`_portara_key` varchar(255) PRIMARY KEY, `b` tinyint(1), `f` double, `t` datetime(6), `j` json)',
    ])
  })

  it('merge on payload keys: unique index statement; mysql key columns varchar(255), pg text', () => {
    const schema = schemaOf({
      id: { type: 'string' },
      ref: { type: 'string' },
      note: { type: 'string' },
    })
    const disposition: WriteDisposition = { mode: 'merge', keys: ['id', 'ref'] }
    const pg = renderDiff({
      dialect: postgresDialect,
      ref: parseTable('public.tx'),
      schema,
      disposition,
    })
    expect(pg.statements).toEqual([
      'CREATE TABLE "public"."tx" ("_portara_key" text PRIMARY KEY, "id" text, "ref" text, "note" text)',
      'CREATE UNIQUE INDEX "tx_portara_merge_key" ON "public"."tx" ("id", "ref")',
    ])
    const my = renderDiff({ dialect: mysqlDialect, ref: parseTable('tx'), schema, disposition })
    expect(my.statements).toEqual([
      'CREATE TABLE `tx` (`_portara_key` varchar(255) PRIMARY KEY, `id` varchar(255), `ref` varchar(255), `note` longtext)',
      'CREATE UNIQUE INDEX `tx_portara_merge_key` ON `tx` (`id`, `ref`)',
    ])
  })

  it('add + widen: existing {n: int8} with stream {n: number} → one ALTER with USING on pg, MODIFY on mysql', () => {
    const schema = schemaOf({ n: { type: 'number' }, extra: { type: 'string' } })
    const pg = renderDiff({
      dialect: postgresDialect,
      ref: parseTable('public.tx'),
      schema,
      disposition: merge,
      existing: [
        { name: '_portara_key', dataType: 'text' },
        { name: 'n', dataType: 'int8' },
      ],
    })
    expect(pg.createTable).toBe(false)
    expect(pg.addColumns).toEqual([{ name: 'extra', type: 'text' }])
    expect(pg.alterColumns).toEqual([{ name: 'n', from: 'int8', to: 'double precision' }])
    expect(pg.statements).toEqual([
      'ALTER TABLE "public"."tx" ALTER COLUMN "n" TYPE double precision USING "n"::double precision',
      'ALTER TABLE "public"."tx" ADD COLUMN "extra" text',
    ])
    const my = renderDiff({
      dialect: mysqlDialect,
      ref: parseTable('tx'),
      schema,
      disposition: merge,
      existing: [
        { name: '_portara_key', dataType: 'varchar' },
        { name: 'n', dataType: 'bigint' },
      ],
    })
    expect(my.statements).toEqual([
      'ALTER TABLE `tx` MODIFY `n` double',
      'ALTER TABLE `tx` ADD COLUMN `extra` longtext',
    ])
  })

  it('widens to string when timestamp or boolean meets a different kind', () => {
    const pg = renderDiff({
      dialect: postgresDialect,
      ref: { table: 'tx' },
      schema: schemaOf({ a: { type: 'string' }, b: { type: 'boolean' } }),
      disposition: merge,
      existing: [
        { name: 'a', dataType: 'timestamptz' },
        { name: 'b', dataType: 'int8' },
      ],
    })
    expect(pg.statements).toEqual([
      'ALTER TABLE "tx" ALTER COLUMN "a" TYPE text USING "a"::text',
      'ALTER TABLE "tx" ALTER COLUMN "b" TYPE text USING "b"::text',
    ])
  })

  it('never narrows: existing text with stream integer → no alter, no statements', () => {
    const schema = schemaOf({ n: { type: 'integer' } })
    for (const [dialect, dataType] of [
      [postgresDialect, 'text'],
      [mysqlDialect, 'longtext'],
    ] as const) {
      const d = renderDiff({
        dialect,
        ref: { table: 'tx' },
        schema,
        disposition: merge,
        existing: [{ name: 'n', dataType }],
      })
      expect(d.alterColumns).toEqual([])
      expect(d.addColumns).toEqual([])
      expect(d.statements).toEqual([])
    }
  })

  it('json vs scalar column mismatch throws DestinationConfigError', () => {
    const args = { ref: { table: 'tx' }, disposition: merge }
    expect(() =>
      renderDiff({
        ...args,
        dialect: postgresDialect,
        schema: schemaOf({ c: { type: 'object' } }),
        existing: [{ name: 'c', dataType: 'text' }],
      }),
    ).toThrow(DestinationConfigError)
    expect(() =>
      renderDiff({
        ...args,
        dialect: mysqlDialect,
        schema: schemaOf({ c: { type: 'string' } }),
        existing: [{ name: 'c', dataType: 'json' }],
      }),
    ).toThrow(/column c: table has json, stream has string; fix with a transform/)
  })

  it('extraColumns reported, never dropped: no DROP in any statement ever', () => {
    const d = renderDiff({
      dialect: postgresDialect,
      ref: { table: 'tx' },
      schema: schemaOf({ n: { type: 'number' }, fresh: { type: 'boolean' } }),
      disposition: merge,
      existing: [
        { name: '_portara_key', dataType: 'text' },
        { name: 'n', dataType: 'int8' },
        { name: 'legacy', dataType: 'text' },
      ],
    })
    expect(d.extraColumns).toEqual(['legacy'])
    expect(d.statements.length).toBeGreaterThan(0)
    expect(d.statements.join('\n')).not.toMatch(/DROP/i)
    const created = renderDiff({
      dialect: mysqlDialect,
      ref: { table: 'tx' },
      schema: schemaOf({ n: { type: 'number' } }),
      disposition: { mode: 'replace' },
    })
    expect(created.statements.join('\n')).not.toMatch(/DROP/i)
  })
})

describe('merge on an existing table', () => {
  const schema = schemaOf({ id: { type: 'string' }, v: { type: 'integer' } })
  const disposition: WriteDisposition = { mode: 'merge', keys: ['id'] }
  const existing = [
    { name: '_portara_key', dataType: 'text' },
    { name: 'id', dataType: 'text' },
    { name: 'v', dataType: 'bigint' },
  ]

  it('emits CREATE UNIQUE INDEX when no unique index matches the keys', () => {
    const pg = renderDiff({
      dialect: postgresDialect,
      ref: parseTable('public.tx'),
      schema,
      disposition,
      existing,
      existingUniqueIndexes: [['_portara_key']],
    })
    expect(pg.statements).toEqual([
      'CREATE UNIQUE INDEX "tx_portara_merge_key" ON "public"."tx" ("id")',
    ])
    const my = renderDiff({
      dialect: mysqlDialect,
      ref: parseTable('tx'),
      schema,
      disposition,
      existing: [
        { name: 'id', dataType: 'varchar' },
        { name: 'v', dataType: 'bigint' },
      ],
      existingUniqueIndexes: [['_portara_key']],
    })
    expect(my.statements).toEqual(['CREATE UNIQUE INDEX `tx_portara_merge_key` ON `tx` (`id`)'])
  })

  it('emits no index statement when a matching unique index exists (order-insensitive)', () => {
    const two: WriteDisposition = { mode: 'merge', keys: ['id', 'v'] }
    const d = renderDiff({
      dialect: postgresDialect,
      ref: { table: 'tx' },
      schema,
      disposition: two,
      existing,
      existingUniqueIndexes: [['v', 'id']],
    })
    expect(d.statements).toEqual([])
  })

  it('throws when unique index info is unknown', () => {
    expect(() =>
      renderDiff({ dialect: postgresDialect, ref: { table: 'tx' }, schema, disposition, existing }),
    ).toThrow(DestinationConfigError)
  })

  it('merge-key string columns stay varchar(255) on mysql for ADD COLUMN and widen', () => {
    const d = renderDiff({
      dialect: mysqlDialect,
      ref: { table: 'tx' },
      schema: schemaOf({ id: { type: 'string' }, code: { type: 'string' } }),
      disposition: { mode: 'merge', keys: ['id', 'code'] },
      existing: [{ name: 'id', dataType: 'bigint' }],
      existingUniqueIndexes: [['id', 'code']],
    })
    expect(d.statements).toEqual([
      'ALTER TABLE `tx` MODIFY `id` varchar(255)',
      'ALTER TABLE `tx` ADD COLUMN `code` varchar(255)',
    ])
  })
})

describe('parseTable and quoting', () => {
  it('splits public.tx and leaves tx bare; identifiers are quoted in every statement', () => {
    expect(parseTable('public.tx')).toEqual({ schema: 'public', table: 'tx' })
    expect(parseTable('tx')).toEqual({ table: 'tx' })
    expect(() => parseTable('a.b.c')).toThrow(DestinationConfigError)
    expect(() => parseTable('.tx')).toThrow(DestinationConfigError)
    expect(postgresDialect.quote('a"b')).toBe('"a""b"')
    expect(mysqlDialect.quote('a`b')).toBe('`a``b`')
    const d = renderDiff({
      dialect: postgresDialect,
      ref: parseTable('s.t'),
      schema: schemaOf({ c: { type: 'string' } }),
      disposition: merge,
      existing: [{ name: 'z', dataType: 'text' }],
    })
    expect(d.statements).toEqual(['ALTER TABLE "s"."t" ADD COLUMN "c" text'])
  })
})

describe('classify', () => {
  it('pg 23503 row/retryable, 23505 row/terminal, 28P01 run, unknown run', () => {
    const c = (code: unknown) => postgresDialect.classify({ code })
    expect(c('23503')).toEqual({ scope: 'row', errorClass: 'retryable' })
    for (const code of ['23505', '23502', '23514', '22P02', '22001', '42804'])
      expect(c(code)).toEqual({ scope: 'row', errorClass: 'terminal' })
    for (const code of ['08006', '28P01', '3D000', '57P01', '42501'])
      expect(c(code).scope).toBe('run')
    expect(c('XX000').scope).toBe('run')
    expect(postgresDialect.classify(new Error('boom')).scope).toBe('run')
    expect(postgresDialect.classify(undefined).scope).toBe('run')
  })

  it('mysql 1452 row/retryable, 1062 row/terminal, 1045 run, unknown run', () => {
    const c = (errno: unknown) => mysqlDialect.classify({ errno })
    expect(c(1452)).toEqual({ scope: 'row', errorClass: 'retryable' })
    for (const n of [1062, 1048, 1264, 1366, 1292, 3140, 1406])
      expect(c(n)).toEqual({ scope: 'row', errorClass: 'terminal' })
    for (const n of [1044, 1045, 1142, 2002, 2003, 2013]) expect(c(n).scope).toBe('run')
    expect(c(9999).scope).toBe('run')
    expect(mysqlDialect.classify(new Error('boom')).scope).toBe('run')
  })
})

describe('kindOf and manifests', () => {
  it('maps information-schema types back to kinds', () => {
    expect(postgresDialect.kindOf('bool')).toBe('boolean')
    expect(postgresDialect.kindOf('int4')).toBe('integer')
    expect(postgresDialect.kindOf('numeric')).toBe('number')
    expect(postgresDialect.kindOf('varchar')).toBe('string')
    expect(postgresDialect.kindOf('timestamptz')).toBe('timestamp')
    expect(postgresDialect.kindOf('jsonb')).toBe('json')
    expect(postgresDialect.kindOf('uuid')).toBeUndefined()
    expect(mysqlDialect.kindOf('tinyint')).toBe('boolean')
    expect(mysqlDialect.kindOf('int')).toBe('integer')
    expect(mysqlDialect.kindOf('decimal')).toBe('number')
    expect(mysqlDialect.kindOf('longtext')).toBe('string')
    expect(mysqlDialect.kindOf('datetime')).toBe('timestamp')
    expect(mysqlDialect.kindOf('json')).toBe('json')
    expect(mysqlDialect.kindOf('blob')).toBeUndefined()
  })

  it('manifests describe database destinations', () => {
    for (const [m, id] of [
      [postgresManifest, 'postgres'],
      [mysqlManifest, 'mysql'],
    ] as const) {
      expect(m.id).toBe(id)
      expect(m.kind).toBe('destination')
      expect(m.interface).toBe('database')
      expect(m.capabilities.writeModes).toEqual(['append', 'merge', 'replace'])
      expect(m.capabilities.managedDdl).toBe(true)
      expect(m.capabilities.merge).toBe(true)
      expect(m.configSchema).toMatchObject({ required: ['connection', 'table'] })
      expect(m.examples).toHaveLength(1)
    }
  })
})

describe('a merge key must be indexable', () => {
  const schema = schemaOf({ id: { type: 'string' }, note: { type: 'string' } })
  const onId: WriteDisposition = { mode: 'merge', keys: ['id'] }

  it('mysql narrows an existing longtext merge key to varchar(255)', () => {
    const d = renderDiff({
      dialect: mysqlDialect,
      ref: parseTable('tx'),
      schema,
      disposition: onId,
      existing: [
        { name: '_portara_key', dataType: 'varchar' },
        { name: 'id', dataType: 'longtext' },
        { name: 'note', dataType: 'longtext' },
      ],
      existingUniqueIndexes: [['_portara_key']],
    })
    expect(d.alterColumns).toEqual([{ name: 'id', from: 'longtext', to: 'varchar(255)' }])
    expect(d.statements).toEqual([
      'ALTER TABLE `tx` MODIFY `id` varchar(255)',
      'CREATE UNIQUE INDEX `tx_portara_merge_key` ON `tx` (`id`)',
    ])
  })

  it('mysql leaves a non-key longtext column and an already-bounded key alone', () => {
    const d = renderDiff({
      dialect: mysqlDialect,
      ref: parseTable('tx'),
      schema,
      disposition: onId,
      existing: [
        { name: '_portara_key', dataType: 'varchar' },
        { name: 'id', dataType: 'varchar' },
        { name: 'note', dataType: 'longtext' },
      ],
      existingUniqueIndexes: [['_portara_key'], ['id']],
    })
    expect(d.alterColumns).toEqual([])
    expect(d.statements).toEqual([])
  })

  it('postgres indexes text of any length, so it plans nothing', () => {
    const d = renderDiff({
      dialect: postgresDialect,
      ref: parseTable('tx'),
      schema,
      disposition: onId,
      existing: [
        { name: '_portara_key', dataType: 'text' },
        { name: 'id', dataType: 'text' },
        { name: 'note', dataType: 'text' },
      ],
      existingUniqueIndexes: [['_portara_key'], ['id']],
    })
    expect(d.alterColumns).toEqual([])
    expect(d.statements).toEqual([])
  })
})

describe('merge index name stays inside the identifier limit', () => {
  const long = 'customer_invoice_reconciliation_staging_table_for_the_eu_region'

  it('a short table name keeps the plain name', () => {
    expect(mergeIndexName('tx', 63)).toBe('tx_portara_merge_key')
  })

  it('a long one is shortened, deterministic, and fits both dialects', () => {
    for (const limit of [postgresDialect.maxIdentifier, mysqlDialect.maxIdentifier]) {
      const name = mergeIndexName(long, limit)
      expect(Buffer.byteLength(name)).toBeLessThanOrEqual(limit)
      expect(name.endsWith('_portara_merge_key')).toBe(true)
      expect(mergeIndexName(long, limit)).toBe(name) // same input, same name
    }
  })

  it('two long names that share a prefix do not collide', () => {
    const a = mergeIndexName(`${long}_a`, 63)
    const b = mergeIndexName(`${long}_b`, 63)
    expect(a).not.toBe(b)
  })

  it('the rendered statement uses the shortened name', () => {
    const d = renderDiff({
      dialect: postgresDialect,
      ref: parseTable(long),
      schema: schemaOf({ id: { type: 'string' } }),
      disposition: { mode: 'merge', keys: ['id'] },
    })
    const index = d.statements.find((s) => s.includes('CREATE UNIQUE INDEX')) ?? ''
    const quoted = /CREATE UNIQUE INDEX "([^"]+)"/u.exec(index)?.[1] ?? ''
    expect(quoted.length).toBeLessThanOrEqual(63)
    expect(quoted).toBe(mergeIndexName(long, 63))
  })
})
