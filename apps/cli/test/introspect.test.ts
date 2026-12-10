import { validateSourceProfile } from '@portara-io/core'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { fixtures, portara } from './helpers.js'

const tmp = (): string => realpathSync(mkdtempSync(join(tmpdir(), 'portara-introspect-')))
const parse = (s: string): Record<string, unknown> => JSON.parse(s) as Record<string, unknown>
interface Report {
  ok: boolean
  path: string
  samplesPath?: string
  profile: {
    streams: {
      name: string
      rowsSampled: number
      candidateKeys: string[][]
      cursorKind?: string
      fields: { path: string; candidateKey: boolean }[]
    }[]
  }
}

let port = 0
const server = createServer((req, res) => {
  const page = Number(new URL(req.url ?? '/', 'http://x').searchParams.get('page') ?? '1')
  res.setHeader('content-type', 'application/json')
  res.end(
    JSON.stringify({
      data:
        page === 1
          ? Array.from({ length: 25 }, (_, i) => ({
              id: i + 1,
              updated_at: `2026-01-${String(i + 1).padStart(2, '0')}`,
              name: `ZQX-SENTINEL-${i}`,
            }))
          : [],
    }),
  )
})
beforeAll(async () => {
  await new Promise<void>((r) => {
    server.listen(0, () => {
      port = (server.address() as { port: number }).port
      r()
    })
  })
})
afterAll(() => server.close())

describe('portara introspect', () => {
  it('profiles a csv source into .portara/profiles, value-free, schema-valid', async () => {
    const d = tmp()
    mkdirSync(join(d, 'data'))
    writeFileSync(
      join(d, 'data', 'a.csv'),
      'id,name\n' +
        Array.from({ length: 25 }, (_, i) => `${i + 1},ZQX-SENTINEL-${i}`).join('\n') +
        '\n',
    )
    writeFileSync(join(d, 'p.yml'), readFileSync(join(fixtures, 'csv-local.yml'), 'utf8'))
    const r = await portara(['introspect', 'p.yml', '--work-dir', '.portara', '--json'], {}, d)
    expect(r.code, r.stdout + r.stderr).toBe(0)
    const rep = parse(r.stdout) as unknown as Report
    expect(rep.path).toBe(join(d, '.portara', 'profiles', 'local-csv.json'))
    expect(existsSync(rep.path)).toBe(true)
    const onDisk = parse(readFileSync(rep.path, 'utf8'))
    expect(validateSourceProfile(onDisk).ok).toBe(true)
    expect(onDisk).toEqual(rep.profile)
    expect(r.stdout).not.toContain('ZQX')
    expect(readFileSync(rep.path, 'utf8')).not.toContain('ZQX')
    const s = rep.profile.streams[0]!
    expect(s).toMatchObject({ rowsSampled: 25, cursorKind: 'file-watermark' })
    expect(s.fields.find((f) => f.path === 'id')?.candidateKey).toBe(true)
    expect(rep.samplesPath).toBeUndefined()
  })
  it('--samples writes a 0600 file with values, and the human output has none', async () => {
    const d = tmp()
    mkdirSync(join(d, 'data'))
    writeFileSync(join(d, 'data', 'a.csv'), 'id,name\n1,ZQX-SENTINEL\n2,b\n')
    writeFileSync(join(d, 'p.yml'), readFileSync(join(fixtures, 'csv-local.yml'), 'utf8'))
    const r = await portara(
      ['introspect', 'p.yml', '--work-dir', '.portara', '--samples', '5'],
      {},
      d,
    )
    expect(r.code, r.stdout + r.stderr).toBe(0)
    expect(r.stdout).toContain('local-csv')
    expect(r.stdout).not.toContain('ZQX')
    const samples = join(d, '.portara', 'profiles', 'local-csv.samples.json')
    expect(readFileSync(samples, 'utf8')).toContain('ZQX-SENTINEL')
    expect(statSync(samples).mode & 0o777).toBe(0o600)
    // An existing, world-readable samples file is replaced, not rewritten in place.
    chmodSync(samples, 0o644)
    const again = await portara(
      ['introspect', 'p.yml', '--work-dir', '.portara', '--samples', '5'],
      {},
      d,
    )
    expect(again.code, again.stdout + again.stderr).toBe(0)
    expect(statSync(samples).mode & 0o777).toBe(0o600)
  })
  it('profiles a rest source through its cache and stops at --sample-rows', async () => {
    const d = tmp()
    writeFileSync(
      join(d, 'p.yml'),
      `version: 1\npipeline: local\nsource:\n  id: api\n  type: rest\n  baseUrl: http://127.0.0.1:${port}\n  pagination: { strategy: page, size: 25 }\n  streams:\n    - { name: items, request: { path: /items }, records: "$.data[*]", keyFields: [id] }\n`,
    )
    const r = await portara(
      ['introspect', 'p.yml', '--work-dir', '.portara', '--sample-rows', '10', '--json'],
      {},
      d,
    )
    expect(r.code, r.stdout + r.stderr).toBe(0)
    const rep = parse(r.stdout) as unknown as Report
    // The page holds 25 rows; the profile counts exactly --sample-rows of them.
    expect(rep.profile.streams[0]?.rowsSampled).toBe(10)
    expect(r.stdout).not.toContain('ZQX')
  })
  it('exit codes: unreadable 2, invalid 3, expired consent 4', async () => {
    const d = tmp()
    expect((await portara(['introspect', 'nope.yml', '--json'], {}, d)).code).toBe(2)
    expect(
      (await portara(['introspect', join(fixtures, 'invalid.yml'), '--json'], {}, d)).code,
    ).toBe(3)
    const r = await portara(
      [
        'introspect',
        join(fixtures, 'fixture-auth-expired.yml'),
        '--work-dir',
        join(d, '.portara'),
        '--json',
      ],
      {},
      d,
    )
    expect(r.code, r.stdout + r.stderr).toBe(4)
  })
  it('a bad --sample-rows or --samples is a usage error before any engine runs', async () => {
    const d = tmp()
    mkdirSync(join(d, 'data'))
    writeFileSync(join(d, 'data', 'a.csv'), 'id\n1\n')
    writeFileSync(join(d, 'p.yml'), readFileSync(join(fixtures, 'csv-local.yml'), 'utf8'))
    for (const bad of ['abc', '0', '-3', '2.5']) {
      const r = await portara(['introspect', 'p.yml', '--sample-rows', bad, '--json'], {}, d)
      expect(r.code, r.stdout + r.stderr).toBe(2)
      expect(JSON.stringify(parse(r.stdout)['errors'])).toContain(
        `--sample-rows: expected a positive integer, got \\"${bad}\\"`,
      )
    }
    const s = await portara(['introspect', 'p.yml', '--samples', 'x', '--json'], {}, d)
    expect(s.code).toBe(2)
    expect(existsSync(join(d, '.portara', 'profiles'))).toBe(false)
  })
})

describe('a reader error carries no input text', () => {
  it('a CSV quote error: draft --json and introspect --json name the position, never the cell', async () => {
    const d = tmp()
    writeFileSync(join(d, 's.csv'), 'Id,Name,Amount\n1,alpha,10\n2,ZQX-SENTINEL"x,20\n')
    writeFileSync(
      join(d, 'p.yml'),
      'version: 1\npipeline: s\nsource:\n  id: s\n  type: csv\n  path: ./s.csv\n',
    )
    const draft = await portara(['draft', 's.csv', '--type', 'csv', '--json'], {}, d)
    expect(draft.code).toBe(1)
    expect(draft.stdout).toContain('INVALID_OPENING_QUOTE')
    expect(draft.stdout + draft.stderr).not.toContain('ZQX')
    const intro = await portara(['introspect', 'p.yml', '--json'], {}, d)
    expect(intro.code).toBe(1)
    expect(intro.stdout).toContain('INVALID_OPENING_QUOTE')
    expect(intro.stdout + intro.stderr).not.toContain('ZQX')
  })
})
