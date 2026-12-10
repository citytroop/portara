import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { examples, fixtures, portara } from './helpers.js'

const here = dirname(fileURLToPath(import.meta.url))
const pkg = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')) as {
  version: string
}

describe('portara --version', () => {
  it('prints the package version', async () => {
    const { code, stdout } = await portara(['--version'])
    expect(code).toBe(0)
    expect(stdout.trim()).toBe(pkg.version)
  })
})

describe('portara validate', () => {
  it('exits 0 with a JSON report for a valid pipeline', async () => {
    const { code, stdout } = await portara(
      ['validate', join(examples, 'csv-to-postgres.yml'), '--json'],
      {
        PG_URL: 'postgres://x',
      },
    )
    expect(code).toBe(0)
    expect(JSON.parse(stdout)).toEqual({
      ok: true,
      pipeline: 'legacy-customers',
      mode: 'migration',
      source: { id: 'crm-export', type: 'csv' },
      target: { id: 'warehouse', type: 'postgres' },
    })
  })

  it('validates a csv pipeline with a mysql target; an unknown mysql option is an error', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'portara-validate-'))
    const file = join(dir, 'p.yml')
    const pipeline = `version: 1
pipeline: csv-to-mysql
source:
  id: local-csv
  type: csv
  path: ./data/*.csv
key: { fields: [id] }
target:
  id: ledger
  type: mysql
  connection: \${env.PORTARA_MYSQL_URL}
  table: customers
  write: { mode: merge }
`
    const env = { PORTARA_MYSQL_URL: 'mysql://u:p@h/db' }
    writeFileSync(file, pipeline)
    const ok = await portara(['validate', file, '--json'], env)
    expect(ok.code, ok.stdout + ok.stderr).toBe(0)
    expect(JSON.parse(ok.stdout)).toMatchObject({
      ok: true,
      source: { type: 'csv' },
      target: { id: 'ledger', type: 'mysql' },
    })
    writeFileSync(file, `${pipeline}  port: 3306\n`)
    const bad = await portara(['validate', file, '--json'], env)
    expect(bad.code, bad.stdout + bad.stderr).toBe(3)
    expect(JSON.parse(bad.stdout).errors).toEqual([
      { path: '/target/port', message: 'is not a known property', keyword: 'additionalProperties' },
    ])
  })

  it('exits 3 on a source type no registered engine implements', async () => {
    const { code, stdout } = await portara(
      ['validate', join(fixtures, 'unknown-type.yml'), '--json'],
      {},
    )
    expect(code).toBe(3)
    const report = JSON.parse(stdout)
    expect(report.ok).toBe(false)
    expect(report.warnings).toBeUndefined()
    expect(report.errors).toEqual([
      {
        path: '/source/type',
        message:
          'no registered connector "mongodb-source"; this build cannot run it. If it comes from a package, add it under plugins:',
        keyword: 'connector',
      },
    ])
  })

  it('fully validates a postgres source block against its manifest', async () => {
    const { code, stdout } = await portara(
      ['validate', join(examples, 'postgres-nightly-sync.yml'), '--json'],
      { CRM_URL: 'postgres://u:p@h/crm', DW_URL: 'postgres://u:p@h/dw' },
    )
    expect(code, stdout).toBe(0)
    const report = JSON.parse(stdout)
    expect(report).toEqual({
      ok: true,
      pipeline: 'crm-sync',
      mode: 'sync',
      source: { id: 'crm', type: 'postgres' },
      target: { id: 'dw', type: 'postgres' },
    })
  })

  it('exits 3 on a postgres source config with an unknown property', async () => {
    const { code, stdout } = await portara(
      ['validate', join(fixtures, 'postgres-source-bad-key.yml'), '--json'],
      {},
    )
    expect(code, stdout).toBe(3)
    const report = JSON.parse(stdout)
    expect(report.ok).toBe(false)
    expect(report.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ keyword: 'additionalProperties' })]),
    )
    expect(report.errors.every((e: { path: string }) => e.path.startsWith('/source'))).toBe(true)
  })

  it('exits 3 with JSON-pointer errors for an invalid pipeline', async () => {
    const { code, stdout } = await portara(['validate', join(fixtures, 'invalid.yml'), '--json'])
    expect(code).toBe(3)
    const report = JSON.parse(stdout)
    expect(report.ok).toBe(false)
    expect(report.errors.map((e: { path: string }) => e.path)).toEqual(
      expect.arrayContaining(['/pipeline', '/version']),
    )
  })

  it('exits 3 and names the env var when one is missing', async () => {
    const { code, stdout } = await portara([
      'validate',
      join(examples, 'csv-to-postgres.yml'),
      '--json',
    ])
    expect(code).toBe(3)
    expect(JSON.parse(stdout).errors).toEqual([
      { path: '/target/connection', message: 'env var PG_URL is not set', keyword: 'env' },
    ])
  })

  it('exits 2 when the file cannot be read', async () => {
    const { code, stdout } = await portara(['validate', join(fixtures, 'nope.yml'), '--json'])
    expect(code).toBe(2)
    expect(JSON.parse(stdout)).toMatchObject({ ok: false, errors: [{ keyword: 'io' }] })
  })

  it('prints a human-readable summary without --json', async () => {
    const { code, stdout } = await portara(['validate', join(fixtures, 'invalid.yml')])
    expect(code).toBe(3)
    expect(stdout).toMatch(/\/pipeline/)
    expect(stdout).toMatch(/is required/)
  })

  it('exits 3 when the connector block fails its manifest configSchema', async () => {
    const { code, stdout } = await portara([
      'validate',
      join(fixtures, 'rest-bad-auth.yml'),
      '--json',
    ])
    expect(code).toBe(3)
    const report = JSON.parse(stdout)
    expect(report.ok).toBe(false)
    expect(report.errors.map((e: { path: string }) => e.path)).toEqual(
      expect.arrayContaining(['/source/auth/strategy']),
    )
  })

  it('prints the connector errors without --json too', async () => {
    const { code, stdout } = await portara(['validate', join(fixtures, 'rest-bad-auth.yml')])
    expect(code).toBe(3)
    expect(stdout).toMatch(/\/source\/auth\/strategy/)
  })

  it('exits 3 when a transform step has an invalid parameter', async () => {
    const { code, stdout } = await portara(
      ['validate', join(fixtures, 'transforms-invalid-cast.yml'), '--json'],
      { PG_URL: 'postgres://x' },
    )
    expect(code).toBe(3)
    const report = JSON.parse(stdout)
    expect(report.ok).toBe(false)
    expect(report.errors).toContainEqual(
      expect.objectContaining({
        path: '/transforms/0/map/amount/cast',
        keyword: 'enum',
      }),
    )
  })

  it('exits 0 when all transform steps are valid', async () => {
    const { code, stdout } = await portara(
      ['validate', join(fixtures, 'transforms-all-valid.yml'), '--json'],
      { PG_URL: 'postgres://x' },
    )
    expect(code).toBe(0)
    const report = JSON.parse(stdout)
    expect(report.ok).toBe(true)
    expect(report.pipeline).toBe('test-all-valid')
  })

  it('exits 3 when llm-classify is used', async () => {
    const { code, stdout } = await portara(
      ['validate', join(fixtures, 'transforms-llm-classify.yml'), '--json'],
      { PG_URL: 'postgres://x' },
    )
    expect(code).toBe(3)
    const report = JSON.parse(stdout)
    expect(report.ok).toBe(false)
    expect(report.errors).toContainEqual(
      expect.objectContaining({
        path: '/transforms/0/llm-classify/instructions',
        keyword: 'required',
      }),
    )
    expect(report.errors).toContainEqual(
      expect.objectContaining({ path: '/transforms/0/llm-classify/send', keyword: 'required' }),
    )
  })
})

describe('usage errors', () => {
  it('exits 2 when a required argument is missing', async () => {
    const { code } = await portara(['validate'])
    expect(code).toBe(2)
  })

  it('exits 2 on an unknown command', async () => {
    const { code } = await portara(['frobnicate'])
    expect(code).toBe(2)
  })

  it('exits 2 on an unknown option', async () => {
    const { code } = await portara(['validate', join(fixtures, 'invalid.yml'), '--bogus'])
    expect(code).toBe(2)
  })

  it('reports usage errors as JSON on stdout when --json is given', async () => {
    const { code, stdout } = await portara(['validate', '--json'])
    expect(code).toBe(2)
    expect(JSON.parse(stdout)).toMatchObject({ ok: false, errors: [{ keyword: 'usage' }] })
  })

  it('still exits 0 for --help', async () => {
    const { code, stdout } = await portara(['--help'])
    expect(code).toBe(0)
    expect(stdout).toMatch(/validate/)
  })
})

describe('portara connectors list', () => {
  it('prints the registered manifests as JSON', async () => {
    const { code, stdout } = await portara(['connectors', 'list', '--json'])
    expect(code).toBe(0)
    const manifests = JSON.parse(stdout) as { id: string; kind: string }[]
    expect(manifests.map((m) => m.id)).toEqual(
      expect.arrayContaining(['rest', 'csv', 'xlsx', 'json', 'flr', 'xml', 'pdf', 'postgres']),
    )
    expect(manifests.filter((m) => m.kind === 'source').length).toBeGreaterThan(0)
    expect(manifests.filter((m) => m.kind === 'destination').map((m) => m.id)).toEqual(
      expect.arrayContaining(['postgres', 'mysql', 'ndjson', 'csv', 'json']),
    )
  })

  // `portara extract --since` sets `incremental.start`; an API source that keeps
  // an incremental window must accept it in its configSchema.
  it('every API source with incremental reads declares incremental.start', async () => {
    const { code, stdout } = await portara(['connectors', 'list', '--json'])
    expect(code).toBe(0)
    const manifests = JSON.parse(stdout) as {
      id: string
      kind: string
      interface?: string
      capabilities: { incremental?: boolean }
      configSchema: {
        properties?: { incremental?: { properties?: { start?: { type?: string } } } }
      }
    }[]
    const api = manifests.filter(
      (m) => m.kind === 'source' && m.interface === 'api' && m.capabilities.incremental === true,
    )
    expect(api.map((m) => m.id)).toEqual(expect.arrayContaining(['rest']))
    const missing = api
      .filter((m) => m.configSchema.properties?.incremental?.properties?.start?.type !== 'string')
      .map((m) => m.id)
    expect(missing).toEqual([])
  })

  // `pnpm connectors:registry` regenerates specs/connectors.json from this same
  // command; this test is what stops the committed file from going stale.
  it('matches the committed specs/connectors.json', async () => {
    const { code, stdout } = await portara(['connectors', 'list', '--json'])
    expect(code).toBe(0)
    const committed = JSON.parse(
      readFileSync(join(here, '..', '..', '..', 'specs', 'connectors.json'), 'utf8'),
    ) as unknown
    expect(JSON.parse(stdout)).toEqual(committed)
  })
})

describe('portara connectors list with plugins', () => {
  /** apps/cli, whose node_modules links `@portara-io/plugin-fixture`. */
  const cliDir = join(here, '..')
  interface Listed {
    id: string
    kind: string
    origin: string
  }
  const list = async (args: string[]): Promise<Listed[]> => {
    const { code, stdout, stderr } = await portara(['connectors', 'list', ...args], {}, cliDir)
    expect(code, stdout + stderr).toBe(0)
    return JSON.parse(stdout) as Listed[]
  }
  const fixtureIds = [
    { id: 'fixture', kind: 'source' },
    { id: 'fixture-auth', kind: 'source' },
    { id: 'memory', kind: 'destination' },
  ]

  it('connectors list --json marks built-ins with origin builtin', async () => {
    const manifests = await list(['--json'])
    expect(manifests.length).toBeGreaterThan(0)
    expect(manifests.every((m) => m.origin === 'builtin')).toBe(true)
    expect(manifests.map((m) => m.id)).not.toContain('fixture-auth')
    const table = await portara(['connectors', 'list'], {}, cliDir)
    expect(table.stdout.split('\n')[0]).toMatch(/^ID\s+KIND\s+VERSION\s+ORIGIN\s+NAME$/)
    expect(table.stdout).toMatch(/\ncsv\s+source\s+\S+\s+builtin\s+/)
  })

  it('connectors list --plugin @portara-io/plugin-fixture adds fixture ids with that origin', async () => {
    const manifests = await list(['--plugin', '@portara-io/plugin-fixture', '--json'])
    for (const { id, kind } of fixtureIds)
      expect(manifests).toContainEqual(
        expect.objectContaining({ id, kind, origin: '@portara-io/plugin-fixture' }),
      )
    expect(manifests.find((m) => m.id === 'csv')?.origin).toBe('builtin')
  })

  it('connectors list --all-plugins includes the fixture engines', async () => {
    const manifests = await list(['--all-plugins', '--json'])
    for (const { id, kind } of fixtureIds)
      expect(manifests).toContainEqual(
        expect.objectContaining({ id, kind, origin: '@portara-io/plugin-fixture' }),
      )
  })

  it('connectors list --plugin <path> --all-plugins loads an installed plugin once, matched by its real folder', async () => {
    // node_modules/@portara-io/plugin-fixture links to packages/plugin-fixture.
    const manifests = await list([
      '--plugin',
      '../../packages/plugin-fixture',
      '--all-plugins',
      '--json',
    ])
    expect(manifests.filter((m) => m.id === 'fixture')).toHaveLength(1)
  })

  it('connectors list --plugin nope exits 3 with a plugin issue at path ""', async () => {
    const { code, stdout } = await portara(
      ['connectors', 'list', '--plugin', 'nope', '--json'],
      {},
      cliDir,
    )
    expect(code).toBe(3)
    const report = JSON.parse(stdout) as {
      ok: boolean
      errors: { path: string; keyword: string; message: string }[]
    }
    expect(report.ok).toBe(false)
    expect(report.errors).toHaveLength(1)
    expect(report.errors[0]).toMatchObject({ path: '', keyword: 'plugin' })
    expect(report.errors[0]?.message).toContain('"nope"')
  })
})

// NOTE for developers and AI agents: plugin behaviour is tested here with the test plugin
// `@portara-io/plugin-fixture` only. Tests that load a real connector package belong in
// that package's own repository, never in this file.
describe('connectors list with a plugin', () => {
  /** The repo root, whose node_modules links `@portara-io/plugin-fixture`. */
  const root = join(here, '..', '..', '..')
  const plugin = '@portara-io/plugin-fixture'

  it('widens the ORIGIN column to the longest origin', async () => {
    const { code, stdout } = await portara(['connectors', 'list', '--plugin', plugin], {}, root)
    expect(code).toBe(0)
    const lines = stdout.trimEnd().split('\n')
    const nameAt = lines[0]!.indexOf('NAME')
    const fromPlugin = lines.find((l) => l.startsWith('fixture '))!
    expect(fromPlugin.slice(nameAt - 1 - plugin.length - 1, nameAt)).toBe(` ${plugin} `)
    for (const l of lines.slice(1)) expect(l[nameAt - 1]).toBe(' ')
  })
})
