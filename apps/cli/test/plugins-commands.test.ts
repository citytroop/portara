import { collectNdjson } from '@portara-io/core'
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { fixtures, portara } from './helpers.js'

interface Issue {
  path: string
  keyword: string
  message: string
}

const parse = (s: string): Record<string, unknown> => JSON.parse(s) as Record<string, unknown>
const tmp = (): string => mkdtempSync(join(tmpdir(), 'portara-plugins-'))
const FIXTURE = join(fixtures, 'plugin-fixture.yml')
const MISSING = join(fixtures, 'plugin-missing.yml')

/** Extract the fixture-plugin pipeline into `<dir>/rows.ndjson`. */
async function extractFixture(dir: string): Promise<string> {
  const out = join(dir, 'rows.ndjson')
  const r = await portara(['extract', FIXTURE, '--out', out, '--work-dir', join(dir, '.portara')])
  expect(r.code, r.stdout + r.stderr).toBe(0)
  return out
}

describe('plugins: in validate', () => {
  it('validate accepts a pipeline using the fixture plugin and reports it', async () => {
    const r = await portara(['validate', FIXTURE, '--json'])
    expect(r.code, r.stdout + r.stderr).toBe(0)
    const report = parse(r.stdout)
    expect(report).toMatchObject({
      ok: true,
      source: { id: 'fx', type: 'fixture' },
      target: { id: 'mem', type: 'memory' },
      plugins: [
        {
          name: '@portara-io/plugin-fixture',
          sources: ['fixture', 'fixture-auth'],
          destinations: ['memory'],
        },
      ],
    })
  })

  it('validate reports a missing plugin at /plugins/0 with exit 3 and still reports schema errors', async () => {
    const r = await portara(['validate', MISSING, '--json'])
    expect(r.code, r.stdout + r.stderr).toBe(3)
    const errors = parse(r.stdout)['errors'] as Issue[]
    expect(errors).toContainEqual(
      expect.objectContaining({ path: '/plugins/0', keyword: 'plugin' }),
    )
    expect(errors.find((e) => e.path === '/plugins/0')?.message).toContain(
      '@portara-io/not-installed',
    )
    // The csv block's own config error is reported alongside the plugin failure.
    expect(errors.some((e) => e.path.startsWith('/source'))).toBe(true)
  })

  it('validate does not call a type unknown when a failed plugin may provide it', async () => {
    const d = tmp()
    const file = join(d, 'p.yml')
    writeFileSync(
      file,
      readFileSync(FIXTURE, 'utf8').replace(
        '@portara-io/plugin-fixture',
        '@portara-io/not-installed',
      ),
    )
    const r = await portara(['validate', file, '--json'])
    expect(r.code, r.stdout + r.stderr).toBe(3)
    const errors = parse(r.stdout)['errors'] as Issue[]
    expect(errors.map((e) => e.path)).toEqual(['/plugins/0'])
  })

  it('validate reports source.type from an unlisted plugin as unknown, exit 3', async () => {
    const d = tmp()
    const file = join(d, 'p.yml')
    writeFileSync(file, readFileSync(FIXTURE, 'utf8').replace(/^plugins:.*\n/m, ''))
    const r = await portara(['validate', file, '--json'])
    expect(r.code, r.stdout + r.stderr).toBe(3)
    const errors = parse(r.stdout)['errors'] as Issue[]
    expect(errors).toContainEqual({
      path: '/source/type',
      keyword: 'connector',
      message:
        'no registered connector "fixture"; this build cannot run it. If it comes from a package, add it under plugins:',
    })
    expect(errors).toContainEqual({
      path: '/target/type',
      keyword: 'destination',
      message:
        'no registered destination "memory"; this build cannot run it. If it comes from a package, add it under plugins:',
    })
  })

  it('a relative plugin resolves next to the pipeline when run from another cwd', async () => {
    const project = tmp()
    cpSync(join(fixtures, 'plugins', 'main-only'), join(project, 'plugin-local'), {
      recursive: true,
    })
    const file = join(project, 'p.yml')
    writeFileSync(
      file,
      `version: 1
pipeline: local-plugin
plugins: ['./plugin-local']
source:
  id: local
  type: main-only-src
`,
    )
    const r = await portara(['validate', file, '--json'], {}, tmp())
    expect(r.code, r.stdout + r.stderr).toBe(0)
    expect(parse(r.stdout)).toMatchObject({
      ok: true,
      plugins: [{ name: 'main-only', sources: ['main-only-src'], destinations: [] }],
    })
  })

  it('a relative plugin resolves next to a pipeline given by a relative path', async () => {
    // cwd is the project's parent, the file is `project/p.yml`: the plugin must
    // resolve against the pipeline file's folder, not against the cwd.
    const parent = tmp()
    const project = join(parent, 'project')
    cpSync(join(fixtures, 'plugins', 'main-only'), join(project, 'plugin-local'), {
      recursive: true,
    })
    writeFileSync(
      join(project, 'p.yml'),
      `version: 1
pipeline: local-plugin
plugins: ['./plugin-local']
source:
  id: local
  type: main-only-src
`,
    )
    const r = await portara(['validate', 'project/p.yml', '--json'], {}, parent)
    expect(r.code, r.stdout + r.stderr).toBe(0)
    expect(parse(r.stdout)).toMatchObject({
      ok: true,
      plugins: [{ name: 'main-only', sources: ['main-only-src'], destinations: [] }],
    })
  })
})

describe('plugins: in extract, auth, introspect and load', () => {
  it('extract runs a fixture-plugin pipeline and writes NDJSON', async () => {
    const out = await extractFixture(tmp())
    const read = await collectNdjson(out)
    expect(read.rows.map((r) => r.payload)).toEqual([
      { id: 1, name: 'Ada' },
      { id: 2, name: 'Grace' },
      { id: 3, name: 'Linus' },
    ])
  })

  it('extract exits 3 before any I/O when a plugin is missing', async () => {
    const d = tmp()
    const out = join(d, 'rows.ndjson')
    const r = await portara(['extract', MISSING, '--out', out, '--json'])
    expect(r.code, r.stdout + r.stderr).toBe(3)
    expect(parse(r.stdout)['errors']).toEqual([
      expect.objectContaining({ path: '/plugins/0', keyword: 'plugin' }),
    ])
    expect(existsSync(out)).toBe(false)
  })

  it('auth status and auth run work through fixture-auth from the plugin', async () => {
    const workDir = join(tmp(), '.portara')
    const file = join(fixtures, 'plugin-fixture-auth.yml')
    const before = await portara(['auth', 'status', file, '--work-dir', workDir, '--json'])
    expect(before.code, before.stdout + before.stderr).toBe(4)
    expect(parse(before.stdout)).toMatchObject({ type: 'fixture-auth', state: 'missing' })

    const run = await portara(['auth', file, '--work-dir', workDir, '--json'])
    expect(run.code, run.stdout + run.stderr).toBe(0)
    expect(parse(run.stdout)).toMatchObject({ ok: true, state: 'valid' })

    const after = await portara(['auth', 'status', file, '--work-dir', workDir, '--json'])
    expect(after.code, after.stdout + after.stderr).toBe(0)
    expect(parse(after.stdout)).toMatchObject({ ok: true, state: 'valid' })
  })

  it('introspect runs a fixture-plugin pipeline', async () => {
    const d = tmp()
    const r = await portara(['introspect', FIXTURE, '--work-dir', join(d, '.portara'), '--json'])
    expect(r.code, r.stdout + r.stderr).toBe(0)
    const report = parse(r.stdout) as {
      ok: boolean
      profile: { type: string; streams: { name: string }[] }
    }
    expect(report.ok).toBe(true)
    expect(report.profile.type).toBe('fixture')
    expect(report.profile.streams.map((s) => s.name)).toEqual(['customers'])
  })

  it('load writes to the memory destination from the plugin', async () => {
    const d = tmp()
    const rows = await extractFixture(d)
    const r = await portara([
      'load',
      FIXTURE,
      '--in',
      rows,
      '--work-dir',
      join(d, '.portara'),
      '--json',
    ])
    expect(r.code, r.stdout + r.stderr).toBe(0)
    expect(parse(r.stdout)).toMatchObject({
      ok: true,
      target: { type: 'memory' },
      rows: { read: 3, written: 3, rejected: 0 },
    })
  })

  it('load exits 3 when a plugin is missing', async () => {
    const d = tmp()
    const rows = await extractFixture(d)
    const file = join(d, 'p.yml')
    writeFileSync(
      file,
      readFileSync(FIXTURE, 'utf8').replace(
        '@portara-io/plugin-fixture',
        '@portara-io/not-installed',
      ),
    )
    const r = await portara(['load', file, '--in', rows, '--json'])
    expect(r.code, r.stdout + r.stderr).toBe(3)
    expect(parse(r.stdout)['errors']).toEqual([
      expect.objectContaining({ path: '/plugins/0', keyword: 'plugin' }),
    ])
  })

  it('transform succeeds when plugins: names a package that is not installed', async () => {
    const d = tmp()
    const rows = await extractFixture(d)
    const file = join(d, 'p.yml')
    writeFileSync(
      file,
      `version: 1
pipeline: transform-only
plugins: ['@portara-io/not-installed']
source:
  id: fx
  type: fixture
transforms:
  - rules:
      - when: 'true'
        set: { tag: seen }
`,
    )
    const r = await portara(
      ['transform', file, '--in', rows, '--out', join(d, 'clean.ndjson'), '--json'],
      {},
      d,
    )
    expect(r.code, r.stdout + r.stderr).toBe(0)
    const clean = await collectNdjson(join(d, 'clean.ndjson'))
    expect(clean.rows.map((row) => row.payload['tag'])).toEqual(['seen', 'seen', 'seen'])
  })
})
