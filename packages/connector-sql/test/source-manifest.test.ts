import { compileValidator, validateManifest } from '@portara-io/core'
import { describe, expect, it } from 'vitest'

import { mysqlSourceManifest, postgresSourceManifest } from '../src/index.js'

describe.each([
  ['postgres', postgresSourceManifest, 'postgres://u:p@h:5432/db'],
  ['mysql', mysqlSourceManifest, 'mysql://u:p@h:3306/db'],
])('%s source manifest', (id, manifest, dsn) => {
  const validate = compileValidator(manifest.configSchema)

  it('validates against connector-manifest.schema.json', () => {
    const res = validateManifest(manifest)
    expect(res.ok, res.ok ? '' : JSON.stringify(res.errors)).toBe(true)
  })

  it('is a database source with keyset cursors', () => {
    expect(manifest.id).toBe(id)
    expect(manifest.kind).toBe('source')
    expect(manifest.interface).toBe('database')
    expect(manifest.capabilities.incremental).toBe(true)
    expect(manifest.capabilities.cursorKinds).toEqual(['keyset', 'none'])
  })

  it('accepts its own examples', () => {
    expect(manifest.examples.length).toBeGreaterThanOrEqual(1)
    for (const ex of manifest.examples) expect(validate(ex.config).ok).toBe(true)
  })

  it('accepts a full table config', () => {
    const res = validate({
      connection: dsn,
      schema: 'public',
      table: 'customers',
      columns: ['customer_id', 'name', 'updated_at'],
      cursorField: 'updated_at',
      batchSize: 500,
      statementTimeoutMs: 60000,
      onError: 'reject',
      maxRejects: 10,
      incremental: { cursorField: 'updated_at', overlap: '1h', start: '2026-01-01' },
      key: { strategy: 'natural', fields: ['customer_id'] },
    })
    expect(res.ok, res.ok ? '' : JSON.stringify(res.errors)).toBe(true)
  })

  it('accepts a query config with a stream name', () => {
    const res = validate({
      connection: dsn,
      query: 'select id, updated_at from customers',
      stream: 'customers',
      cursorField: 'updated_at',
    })
    expect(res.ok, res.ok ? '' : JSON.stringify(res.errors)).toBe(true)
  })

  it('rejects table and query together', () => {
    expect(validate({ connection: dsn, table: 't', query: 'select 1' }).ok).toBe(false)
    expect(validate({ connection: dsn, table: 't', query: 'select 1', stream: 's' }).ok).toBe(false)
  })

  it('accepts orderBy on a query source only', () => {
    expect(
      validate({ connection: dsn, query: 'select a from t', stream: 's', orderBy: ['a'] }).ok,
    ).toBe(true)
    expect(validate({ connection: dsn, table: 't', orderBy: ['a'] }).ok).toBe(false)
  })

  it('rejects a query without a stream name', () => {
    expect(validate({ connection: dsn, query: 'select 1' }).ok).toBe(false)
  })

  it('rejects a config with neither table nor query', () => {
    expect(validate({ connection: dsn }).ok).toBe(false)
  })

  it('rejects an empty stream or schema', () => {
    expect(validate({ connection: dsn, table: 't', stream: '' }).ok).toBe(false)
    expect(validate({ connection: dsn, table: 't', schema: '' }).ok).toBe(false)
    expect(
      validate({ connection: dsn, query: 'select 1 as a', stream: '', orderBy: ['a'] }).ok,
    ).toBe(false)
  })

  it('rejects an unknown property', () => {
    expect(validate({ connection: dsn, table: 't', tabel: 't' }).ok).toBe(false)
  })
})
