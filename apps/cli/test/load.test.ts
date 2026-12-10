import { DestinationConfigError } from '@portara-io/core'
import { spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { defaultLoadFailedPath, isInvalidError } from '../src/commands/load.js'
import { bin, portara } from './helpers.js'

const parse = (s: string): Record<string, unknown> => JSON.parse(s) as Record<string, unknown>

const PIPELINE = (target: string): string => `version: 1
pipeline: acme-csv
source:
  id: local-csv
  type: csv
  path: ./data/*.csv
  fields: { id: { type: integer } }
key: { fields: [id] }
schema: { mode: infer, sampleRows: 100 }
${target}`

const NDJSON_TARGET = `target:
  id: out
  type: ndjson
  path: ./out/rows.ndjson
`

const CSV = 'id,name\n1,Ada\n2,Grace\n3,Linus\n'

/** A project with a CSV already extracted to rows.ndjson. */
async function project(target = NDJSON_TARGET): Promise<string> {
  const d = mkdtempSync(join(tmpdir(), 'portara-load-'))
  mkdirSync(join(d, 'data'))
  writeFileSync(join(d, 'data', 'a.csv'), CSV)
  writeFileSync(join(d, 'p.yml'), PIPELINE(target))
  const ex = await portara(['extract', 'p.yml', '--out', 'rows.ndjson', '--json'], {}, d)
  expect(ex.code, ex.stdout + ex.stderr).toBe(0)
  return d
}

describe('portara load', () => {
  it('loads 3 rows into an ndjson target: report rows 3/3/0, file has 3 canonical lines, exit 0', async () => {
    const d = await project()
    const r = await portara(['load', 'p.yml', '--in', 'rows.ndjson', '--json'], {}, d)
    expect(r.code, r.stdout + r.stderr).toBe(0)
    const report = parse(r.stdout) as {
      ok: boolean
      rows: unknown
      mode: string
      target: { type: string; path: string }
      aborted: boolean
      dryRun: boolean
      failed: string
      sourceId: string
      cursor: { kind: string }
      ddl: { statements: string[] }
    }
    expect(report.ok).toBe(true)
    expect(report.rows).toEqual({ read: 3, written: 3, rejected: 0 })
    expect(report.mode).toBe('merge')
    expect(report.target).toMatchObject({ type: 'ndjson' })
    expect(report.aborted).toBe(false)
    expect(report.dryRun).toBe(false)
    expect(report.sourceId).toBe('local-csv')
    expect(report.failed).toBe('rows.load-failed.ndjson')
    expect(report.cursor.kind).toBe('file-watermark')
    expect(report.ddl.statements).toEqual([])
    const lines = readFileSync(join(d, 'out', 'rows.ndjson'), 'utf8')
      .trim()
      .split('\n')
    expect(lines).toHaveLength(3)
    expect(readFileSync(join(d, 'rows.load-failed.ndjson'), 'utf8')).toContain('"type":"end"')
  })

  it('merge rerun on the same input leaves the file byte-identical', async () => {
    const d = await project()
    const args = ['load', 'p.yml', '--in', 'rows.ndjson', '--json']
    expect((await portara(args, {}, d)).code).toBe(0)
    const first = readFileSync(join(d, 'out', 'rows.ndjson'))
    expect((await portara(args, {}, d)).code).toBe(0)
    expect(readFileSync(join(d, 'out', 'rows.ndjson')).equals(first)).toBe(true)
  })

  it('dry-run writes nothing and reports the diff; no failed file is created', async () => {
    const d = await project()
    const r = await portara(['load', 'p.yml', '--in', 'rows.ndjson', '--dry-run', '--json'], {}, d)
    expect(r.code, r.stdout + r.stderr).toBe(0)
    const report = parse(r.stdout) as { dryRun: boolean; ddl: { statements: string[] } }
    expect(report.dryRun).toBe(true)
    expect(Array.isArray(report.ddl.statements)).toBe(true)
    expect(existsSync(join(d, 'out', 'rows.ndjson'))).toBe(false)
    expect(existsSync(join(d, 'rows.load-failed.ndjson'))).toBe(false)
  })

  it('missing target block → exit 3; unknown target type → exit 3', async () => {
    const d = await project('')
    const a = await portara(['load', 'p.yml', '--in', 'rows.ndjson', '--json'], {}, d)
    expect(a.code, a.stdout + a.stderr).toBe(3)
    expect(a.stdout).toContain('pipeline has no target: block')
    writeFileSync(join(d, 'q.yml'), PIPELINE('target:\n  id: x\n  type: nosuch\n'))
    const b = await portara(['load', 'q.yml', '--in', 'rows.ndjson', '--json'], {}, d)
    expect(b.code, b.stdout + b.stderr).toBe(3)
    expect(b.stdout).toContain('nosuch')
  })

  it('json target with write mode append → exit 3 naming the mode', async () => {
    const d = await project(
      'target:\n  id: out\n  type: json\n  path: ./out/rows.json\n  write: { mode: append }\n',
    )
    const r = await portara(['load', 'p.yml', '--in', 'rows.ndjson', '--json'], {}, d)
    expect(r.code, r.stdout + r.stderr).toBe(3)
    expect(r.stdout).toContain('target type json does not support append')
  })

  it('bad target config fails load at /target/... with exit 3', async () => {
    const d = await project('target:\n  id: out\n  type: ndjson\n  paht: ./x\n')
    const r = await portara(['load', 'p.yml', '--in', 'rows.ndjson', '--json'], {}, d)
    expect(r.code, r.stdout + r.stderr).toBe(3)
    expect(r.stdout).toContain('"/target')
  })

  it('--in - (stdin) stages to workDir and loads', async () => {
    const d = await project()
    const text = readFileSync(join(d, 'rows.ndjson'))
    const r = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (resolve, reject) => {
        const child = spawn(process.execPath, [bin, 'load', 'p.yml', '--in', '-', '--json'], {
          env: { PATH: process.env['PATH'] ?? '' },
          cwd: d,
        })
        let stdout = ''
        let stderr = ''
        child.stdout.setEncoding('utf8').on('data', (c: string) => (stdout += c))
        child.stderr.setEncoding('utf8').on('data', (c: string) => (stderr += c))
        child.on('error', reject)
        child.on('close', (code) => resolve({ code, stdout, stderr }))
        child.stdin.end(text)
      },
    )
    expect(r.code, r.stdout + r.stderr).toBe(0)
    expect(parse(r.stdout)['rows']).toEqual({ read: 3, written: 3, rejected: 0 })
    expect(parse(r.stdout)['failed']).toBe('load-failed.ndjson')
    // The staged copy is removed after the run.
    const stage = join(d, '.portara', 'stage')
    expect(existsSync(stage) ? readdirSync(stage) : []).toEqual([])
    expect(
      readFileSync(join(d, 'out', 'rows.ndjson'), 'utf8')
        .trim()
        .split('\n'),
    ).toHaveLength(3)
  })

  it('--in, --failed collision → exit 2 (path guard)', async () => {
    const d = await project()
    const before = readFileSync(join(d, 'rows.ndjson'))
    const r = await portara(
      ['load', 'p.yml', '--in', 'rows.ndjson', '--failed', './rows.ndjson', '--json'],
      {},
      d,
    )
    expect(r.code, r.stdout + r.stderr).toBe(2)
    expect(readFileSync(join(d, 'rows.ndjson')).equals(before)).toBe(true)
  })

  it('defaultLoadFailedPath maps clean.ndjson → clean.load-failed.ndjson and - → load-failed.ndjson', () => {
    expect(defaultLoadFailedPath('clean.ndjson')).toBe('clean.load-failed.ndjson')
    expect(defaultLoadFailedPath('clean')).toBe('clean.load-failed.ndjson')
    expect(defaultLoadFailedPath('-')).toBe('load-failed.ndjson')
  })
})

describe('destinations in connectors list and validate', () => {
  it('connectors list --json includes postgres/mysql/ndjson/csv/json with kind destination', async () => {
    const r = await portara(['connectors', 'list', '--json'])
    expect(r.code).toBe(0)
    const m = JSON.parse(r.stdout) as { id: string; kind: string }[]
    for (const id of ['postgres', 'mysql', 'ndjson', 'csv', 'json']) {
      expect(m.filter((x) => x.kind === 'destination').map((x) => x.id)).toContain(id)
    }
  })

  it('validate: csv target with write.mode append + ddl managed passes; bad config fails at /target/...', async () => {
    const d = await project()
    writeFileSync(
      join(d, 'ok.yml'),
      PIPELINE(
        'target:\n  id: out\n  type: csv\n  path: ./out/r.csv\n  write: { mode: append }\n  ddl: managed\n',
      ),
    )
    const ok = await portara(['validate', 'ok.yml', '--json'], {}, d)
    expect(ok.code, ok.stdout + ok.stderr).toBe(0)
    writeFileSync(join(d, 'bad.yml'), PIPELINE('target:\n  id: out\n  type: csv\n  paht: x\n'))
    const bad = await portara(['validate', 'bad.yml', '--json'], {}, d)
    expect(bad.code, bad.stdout).toBe(3)
    expect(bad.stdout).toContain('"/target')
    writeFileSync(
      join(d, 'mode.yml'),
      PIPELINE('target:\n  id: o\n  type: json\n  path: x.json\n  write: { mode: append }\n'),
    )
    const mode = await portara(['validate', 'mode.yml', '--json'], {}, d)
    expect(mode.code, mode.stdout).toBe(3)
    writeFileSync(join(d, 'unk.yml'), PIPELINE('target:\n  id: o\n  type: nosuch\n'))
    const unk = await portara(['validate', 'unk.yml', '--json'], {}, d)
    expect(unk.code, unk.stdout).toBe(3)
    const unkReport = JSON.parse(unk.stdout)
    expect(unkReport.ok).toBe(false)
    expect(unkReport.warnings).toBeUndefined()
    expect(unkReport.errors).toEqual([
      {
        path: '/target/type',
        message:
          'no registered destination "nosuch"; this build cannot run it. If it comes from a package, add it under plugins:',
        keyword: 'destination',
      },
    ])
  })
})

describe('isInvalidError', () => {
  it('recognises a destination-config error by code, so a plugin copy of core still exits 3', () => {
    expect(isInvalidError(Object.assign(new Error('x'), { code: 'destination-config' }))).toBe(true)
  })

  it('recognises a real DestinationConfigError', () => {
    expect(isInvalidError(new DestinationConfigError('bad target'))).toBe(true)
  })

  it('does not treat a plain error as invalid input', () => {
    expect(isInvalidError(new Error('x'))).toBe(false)
  })
})
