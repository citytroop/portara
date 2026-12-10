import { makeEngineContext } from '@portara-io/testkit'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { validateCsvConfig } from '../src/config.js'
import { csvProfile, GENERIC_FORMATS, genericPlan, jsonProfile } from '../src/engine.js'
import { dirWith, readAll } from './helpers/run.js'

const ORDERS = 'Order No,First,Last,St,Total\nA1,Ada,Lovelace,A,12.50\nA2,Grace,,D,3.00\n'

describe('fieldMap in the engine', () => {
  it('the record holds only the mapped fields; raw keeps the source; the key is over the mapped record', async () => {
    const d = dirWith({ 'a.csv': ORDERS })
    const { rows, stream } = await readAll(csvProfile(), d, {
      path: 'a.csv',
      fields: { Total: { type: 'decimal' } },
      fieldMap: {
        orderId: 'Order No',
        fullName: { concat: ['First', 'Last'], separator: ' ' },
        status: { lookup: 'St', table: { A: 'active', D: 'deleted' } },
        'amount.net': { negate: 'Total' },
      },
      key: { fields: ['orderId'] },
    })
    expect(rows.map((r) => r.payload)).toEqual([
      { orderId: 'A1', fullName: 'Ada Lovelace', status: 'active', amount: { net: '-12.50' } },
      { orderId: 'A2', fullName: 'Grace', status: 'deleted', amount: { net: '-3.00' } },
    ])
    expect(rows[0]?.meta.raw).toEqual({
      'Order No': 'A1',
      First: 'Ada',
      Last: 'Lovelace',
      St: 'A',
      Total: '12.50',
    })
    expect(stream.keyFields).toEqual(['orderId'])
    expect(new Set(rows.map((r) => r.meta.idempotencyKey)).size).toBe(2)
  })
  it('fieldMap: key.fields must name mapped fields', async () => {
    const d = dirWith({ 'a.csv': ORDERS })
    await expect(
      readAll(csvProfile(), d, {
        path: 'a.csv',
        fieldMap: { orderId: 'Order No' },
        key: { fields: ['Order No'] },
      }),
    ).rejects.toMatchObject({ name: 'ConfigError' })
    await expect(
      readAll(csvProfile(), d, {
        path: 'a.csv',
        fieldMap: { 'order.id': 'Order No' },
        key: { fields: ['order'] },
      }),
    ).rejects.toMatchObject({ name: 'ConfigError' })
  })
  it('a fieldMap name or a key field that could reach an inherited property is a ConfigError', async () => {
    const d = dirWith({ 'a.csv': ORDERS })
    await expect(
      readAll(csvProfile(), d, { path: 'a.csv', fieldMap: { 'constructor.x': 'Order No' } }),
    ).rejects.toMatchObject({ name: 'ConfigError' })
    await expect(
      readAll(csvProfile(), d, {
        path: 'a.csv',
        fieldMap: { '__proto__.polluted': 'First', id: 'Order No' },
      }),
    ).rejects.toMatchObject({ name: 'ConfigError' })
    await expect(
      readAll(csvProfile(), d, {
        path: 'a.csv',
        fieldMap: { id: 'Order No' },
        key: { fields: ['toString'] },
      }),
    ).rejects.toMatchObject({ name: 'ConfigError' })
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined()
    expect(({} as Record<string, unknown>)['x']).toBeUndefined()
  })
  it('a mistake in the block is a ConfigError before any file is read', async () => {
    const d = dirWith({ 'a.csv': ORDERS })
    await expect(
      readAll(csvProfile(), d, {
        path: 'a.csv',
        fieldMap: { a: { from: 'x', const: 1 } } as never,
      }),
    ).rejects.toMatchObject({ name: 'ConfigError' })
  })
  it('a mapped column the file does not have stops the run; optional makes it null', async () => {
    const d = dirWith({ 'a.csv': ORDERS })
    await expect(
      readAll(csvProfile(), d, { path: 'a.csv', fieldMap: { ref: 'Reference' } }),
    ).rejects.toMatchObject({ name: 'FileParseError', row: 2, column: 'ref' })
    const { rows } = await readAll(csvProfile(), d, {
      path: 'a.csv',
      fieldMap: { ref: { from: 'Reference', optional: true }, id: 'Order No' },
    })
    expect(rows.map((r) => r.payload)).toEqual([
      { ref: null, id: 'A1' },
      { ref: null, id: 'A2' },
    ])
  })
  it('a map failure follows onError: the row goes to rejects and the file stays out of the watermark', async () => {
    const d = dirWith({ 'a.csv': ORDERS })
    const { rows, batches, engine } = await readAll(csvProfile(), d, {
      path: 'a.csv',
      onError: 'reject',
      fieldMap: { id: 'Order No', status: { lookup: 'St', table: { A: 'active' } } },
    })
    expect(rows.map((r) => r.payload)).toEqual([{ id: 'A1', status: 'active' }])
    const stats = engine.stats()
    expect(stats.rows).toMatchObject({ emitted: 1, rejected: 1 })
    expect(batches.at(-1)?.cursor.value).toEqual([])
    const rejected = JSON.parse(readFileSync(stats.rejectsPath as string, 'utf8').trim()) as {
      row: number
      column: string
      reason: string
    }
    expect(rejected).toMatchObject({
      row: 3,
      column: 'status',
      reason: 'lookup has no entry for this value and no default',
    })
  })
  it('discover() describes the mapped record; a nested output is an object', async () => {
    const d = dirWith({ 'a.csv': ORDERS })
    const { stream } = await readAll(csvProfile(), d, {
      path: 'a.csv',
      fields: { Total: { type: 'decimal' } },
      fieldMap: { id: 'Order No', total: 'Total', 'who.first': 'First' },
    })
    const properties = (stream.schema as { properties: Record<string, { type: unknown }> })
      .properties
    expect(Object.keys(properties).sort()).toEqual(['id', 'total', 'who'])
    expect(properties['who']).toEqual({ type: 'object' })
    expect(properties['total']).toMatchObject({ type: 'string', format: 'decimal' })
  })
  it('declared mode under a fieldMap advertises no properties; without a map it reports the declared fields', async () => {
    const d = dirWith({ 'a.csv': ORDERS })
    const base = {
      path: 'a.csv',
      fields: { Total: { type: 'decimal' as const } },
      schema: { mode: 'declared' as const },
    }
    const mapped = await readAll(csvProfile(), d, {
      ...base,
      fieldMap: { id: 'Order No', total: 'Total', 'who.first': 'First' },
    })
    expect(mapped.stream.schema).toEqual({ type: 'object', properties: {} })
    const plain = await readAll(csvProfile(), d, base)
    const properties = (plain.stream.schema as { properties: Record<string, unknown> }).properties
    expect(properties['Total']).toMatchObject({ type: 'string', format: 'decimal' })
  })
  it('the same data as CSV and as JSON, mapped to one shape under one stream name, gets the same keys', async () => {
    const d = dirWith({
      'a.csv': 'Ref,Amt\nR1,5.00\nR2,7.25\n',
      'a.json': JSON.stringify([
        { reference: 'R1', value: { amount: '5.00' } },
        { reference: 'R2', value: { amount: '7.25' } },
      ]),
    })
    const csv = await readAll(csvProfile(), d, {
      path: 'a.csv',
      stream: 'payments',
      fieldMap: { ref: 'Ref', amount: 'Amt' },
    })
    const json = await readAll(jsonProfile(), d, {
      path: 'a.json',
      stream: 'payments',
      fieldMap: { ref: 'reference', amount: { from: ['value', 'amount'] } },
    })
    expect(json.rows.map((r) => r.payload)).toEqual(csv.rows.map((r) => r.payload))
    expect(json.rows.map((r) => r.meta.idempotencyKey)).toEqual(
      csv.rows.map((r) => r.meta.idempotencyKey),
    )
  })
  it('the config schema accepts a valid block and rejects a malformed one', () => {
    const ok = validateCsvConfig({
      path: 'a.csv',
      fieldMap: {
        a: 'X',
        b: { negate: 'A', when: 'I', negative: ['D'], positive: ['C'] },
        c: { first: ['C', { negate: 'D' }] },
      },
    })
    expect(ok.ok, JSON.stringify(ok)).toBe(true)
    expect(validateCsvConfig({ path: 'a.csv', fieldMap: { a: { from: 'x', const: 1 } } }).ok).toBe(
      false,
    )
    expect(validateCsvConfig({ path: 'a.csv', fieldMap: {} }).ok).toBe(false)
  })
})

describe('genericPlan', () => {
  it('builds the plan of the named generic engine, with the compiled map on it', async () => {
    const plan = await genericPlan(
      'csv',
      { path: 'a.csv', fieldMap: { id: 'Order No' } },
      makeEngineContext({ sourceId: 'src' }),
    )
    expect(plan.streams).toHaveLength(1)
    expect(plan.streams[0]?.format.kind).toBe('csv')
    expect(typeof plan.streams[0]?.mapRow).toBe('function')
  })
  it('validates the config against that engine’s schema', async () => {
    await expect(genericPlan('flr', { path: 'a.txt' }, makeEngineContext())).rejects.toMatchObject({
      name: 'ConfigError',
      message: expect.stringContaining('/options'),
    })
    await expect(
      genericPlan('csv', { path: 'a.csv', nope: 1 }, makeEngineContext()),
    ).rejects.toMatchObject({ name: 'ConfigError' })
  })
  it('knows every generic format', () => {
    expect(GENERIC_FORMATS).toEqual(['csv', 'xlsx', 'json', 'flr', 'xml', 'pdf'])
  })
})
