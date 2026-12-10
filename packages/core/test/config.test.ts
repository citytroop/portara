import { describe, expect, it } from 'vitest'

import { interpolateEnv, loadPipelineConfig, validatePipelineConfig } from '../src/index.js'

const csvToPostgres = `
version: 1
pipeline: legacy-customers
source:
  id: crm-export
  type: csv
  path: ./data/customers-*.csv
  options: { delimiter: ";", encoding: latin1 }
schema: { mode: infer, sampleRows: 10000, onConflict: widen }
key: { fields: [KundenNr] }
transforms:
  - map:
      rename: { KundenNr: customer_id, Name: full_name }
      cast: { customer_id: integer, balance: { type: decimal, locale: de } }
      default: { country: GR }
      expression: { email_domain: "email != null ? email.split('@')[1] : null" }
  - filter: "status != 'DELETED'"
  - script: ./steps/normalize-phone.ts
target:
  id: warehouse
  type: postgres
  connection: \${env.PG_URL}
  table: customers
  write: { mode: merge, keys: [customer_id] }
  ddl: managed
exceptions: { policy: continue, maxRowErrors: 1000 }
reconcile: { counts: true, checksums: [customer_id, balance] }
`

const nightlySync = `
version: 1
pipeline: crm-sync
mode: sync
source: { id: crm, type: postgres, connection: "\${env.CRM_URL}", table: customers }
incremental: { cursorField: updated_at, overlap: 1h }
target:
  id: dw
  type: postgres
  connection: \${env.DW_URL}
  table: customers
  write: { mode: merge, keys: [customer_id] }
schedule: { cron: "0 2 * * *", timezone: Europe/Athens, lock: true }
staging: { retain: 30d }
reconcile: { window: true, full: { every: 7d } }
exceptions: { policy: continue, replayOpenOnNextRun: true, maxAttempts: 5 }
`

describe('interpolateEnv', () => {
  it('substitutes ${env.NAME} anywhere in a string, recursively', () => {
    const res = interpolateEnv(
      { a: '${env.HOST}', b: ['postgres://${env.HOST}:${env.PORT}/db'], c: 1, d: null },
      { HOST: 'db.local', PORT: '5432' },
    )
    expect(res.errors).toEqual([])
    expect(res.value).toEqual({
      a: 'db.local',
      b: ['postgres://db.local:5432/db'],
      c: 1,
      d: null,
    })
  })

  it('reports a missing variable with its JSON-pointer path and leaves the text intact', () => {
    const res = interpolateEnv({ target: { connection: '${env.MISSING}' } }, {})
    expect(res.errors).toEqual([
      { path: '/target/connection', message: 'env var MISSING is not set', keyword: 'env' },
    ])
  })

  it('ignores other ${...} forms', () => {
    const res = interpolateEnv({ s: '${secrets.X} and ${env.OK}' }, { OK: 'ok' })
    expect(res.value).toEqual({ s: '${secrets.X} and ok' })
  })
})

describe('validatePipelineConfig', () => {
  it('applies the default mode: migration', () => {
    const res = validatePipelineConfig({
      version: 1,
      pipeline: 'p',
      source: { id: 's', type: 'csv' },
    })
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.value.mode).toBe('migration')
  })

  it('reports a missing pipeline name at /pipeline', () => {
    const res = validatePipelineConfig({ version: 1, source: { id: 's', type: 'csv' } })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.errors.map((e) => e.path)).toContain('/pipeline')
  })

  it('rejects version 2 at /version', () => {
    const res = validatePipelineConfig({
      version: 2,
      pipeline: 'p',
      source: { id: 's', type: 'csv' },
    })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.errors.map((e) => e.path)).toContain('/version')
  })

  it('rejects an unknown top-level key at its own path', () => {
    const res = validatePipelineConfig({
      version: 1,
      pipeline: 'p',
      source: { id: 's', type: 'csv' },
      foo: 1,
    })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.errors.map((e) => e.path)).toContain('/foo')
  })

  it('rejects an invalid pipeline slug', () => {
    const res = validatePipelineConfig({
      version: 1,
      pipeline: 'Has Spaces',
      source: { id: 's', type: 'csv' },
    })
    expect(res.ok).toBe(false)
  })

  it('accepts all six transform kinds and rejects a two-key entry', () => {
    const base = { version: 1, pipeline: 'p', source: { id: 's', type: 'csv' } }
    const ok = validatePipelineConfig({
      ...base,
      transforms: [
        { map: { a: { cast: 'integer' } } },
        { filter: 'a > 0' },
        { derive: { b: 'a + 1' } },
        { lookup: { field: 'a', table: { x: 'y' } } },
        { rules: [{ when: 'a', set: { c: 1 } }] },
        { script: './s.mjs' },
      ],
    })
    expect(ok.ok).toBe(true)
    const bad = validatePipelineConfig({
      ...base,
      transforms: [{ lookup: { field: 'a' }, derive: { b: 'a' } }],
    })
    expect(bad.ok).toBe(false)
  })

  it('merge without keys is valid; merge keys [] is not', () => {
    const base = 'version: 1\npipeline: p\nmode: migration\nsource: { id: s, type: csv }\n'
    const ok = loadPipelineConfig(
      base + 'target: { id: t, type: postgres, write: { mode: merge } }',
    )
    expect(ok.ok).toBe(true)
    const bad = loadPipelineConfig(
      base + 'target: { id: t, type: postgres, write: { mode: merge, keys: [] } }',
    )
    expect(bad.ok).toBe(false)
  })
})

describe('loadPipelineConfig', () => {
  it('loads the CSV → Postgres example from the spec', () => {
    const res = loadPipelineConfig(csvToPostgres, { env: { PG_URL: 'postgres://x' } })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.value.pipeline).toBe('legacy-customers')
      expect(res.value.mode).toBe('migration')
      expect(res.value.target?.['connection']).toBe('postgres://x')
      expect(res.value.transforms).toHaveLength(3)
    }
  })

  it('loads the nightly sync example from the spec', () => {
    const res = loadPipelineConfig(nightlySync, { env: { CRM_URL: 'a', DW_URL: 'b' } })
    expect(res).toMatchObject({
      ok: true,
      value: { mode: 'sync', schedule: { cron: '0 2 * * *' } },
    })
  })

  it('fails with a JSON-pointer path when an env var is missing', () => {
    const res = loadPipelineConfig(csvToPostgres, { env: {} })
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.errors).toEqual([
        { path: '/target/connection', message: 'env var PG_URL is not set', keyword: 'env' },
      ])
    }
  })

  it('fails on unparseable YAML without throwing', () => {
    const res = loadPipelineConfig('version: [1', { env: {} })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.errors[0]).toMatchObject({ path: '', keyword: 'yaml' })
  })

  it('hints about quoting when ${env.X} appears unquoted inside a flow mapping', () => {
    const res = loadPipelineConfig('source: { id: s, type: x, connection: ${env.URL} }', {
      env: { URL: 'u' },
    })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.errors[0]!.message).toMatch(/quote/i)
  })

  it('fails when the document is not a mapping', () => {
    const res = loadPipelineConfig('- just\n- a list\n', { env: {} })
    expect(res.ok).toBe(false)
  })
})

describe('validatePipelineConfig plugins', () => {
  const base = { version: 1, pipeline: 'p', source: { id: 's', type: 'csv' } }
  const paths = (plugins: unknown): string[] | undefined => {
    const res = validatePipelineConfig({ ...base, plugins })
    return res.ok ? undefined : res.errors.map((e) => e.path)
  }

  it('accepts package names and relative paths', () => {
    const res = validatePipelineConfig({
      ...base,
      plugins: ['@scope/pkg', './local', '../up/pkg'],
    })
    expect(res.ok).toBe(true)
  })

  it('rejects an empty list at /plugins', () => {
    expect(paths([])).toContain('/plugins')
  })

  it('rejects duplicates at /plugins', () => {
    expect(paths(['a', 'a'])).toContain('/plugins')
  })

  it('rejects an empty entry at /plugins/0', () => {
    expect(paths([''])).toContain('/plugins/0')
  })

  it('rejects an absolute path at /plugins/0 in words, not as the raw pattern', () => {
    const res = validatePipelineConfig({ ...base, plugins: ['./ok', '/abs/path'] })
    expect(res.ok ? [] : res.errors).toEqual([
      {
        path: '/plugins/1',
        keyword: 'pattern',
        message: 'must be a package name or a ./ relative path, not an absolute path',
      },
    ])
  })

  it('rejects a bare string at /plugins', () => {
    expect(paths('pkg')).toContain('/plugins')
  })
})
