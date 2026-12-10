import { collectNdjson } from '@portara-io/core'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { parseSince } from '../src/commands/extract.js'
import { fixtures, portara } from './helpers.js'

let port = 0
let hits = 0
const urls: string[] = []
const server = createServer((req, res) => {
  hits++
  urls.push(req.url ?? '')
  const u = new URL(req.url ?? '/', 'http://x')
  const page = Number(u.searchParams.get('page') ?? '1')
  // A `since` after every fixture row has nothing to return.
  const empty = (u.searchParams.get('since') ?? '') > '2026-01-02'
  const data =
    page === 1 && !empty
      ? [
          { id: 1, updated_at: '2026-01-01' },
          { id: 2, updated_at: '2026-01-02' },
        ]
      : []
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify({ data }))
})

beforeAll(async () => {
  await new Promise<void>((r) =>
    server.listen(0, () => {
      port = (server.address() as { port: number }).port
      r()
    }),
  )
})
afterAll(() => server.close())

function sincePipeline(dir: string): string {
  const file = join(dir, 'since.yml')
  writeFileSync(
    file,
    `version: 1
pipeline: local
source:
  id: local-api
  type: rest
  baseUrl: http://127.0.0.1:${port}
  pagination: { strategy: page, size: 2 }
  cache: { mode: 'off' }
  streams:
    - { name: items, request: { path: /items, query: { since: "{{ window.from }}" } }, records: "$.data[*]", keyFields: [id], cursorField: updated_at }
incremental: { cursorField: updated_at, overlapDays: 1 }
`,
  )
  return file
}

function windowStartPipeline(dir: string): string {
  const file = join(dir, 'window-start.yml')
  writeFileSync(
    file,
    `version: 1
pipeline: local
source:
  id: local-api
  type: rest
  baseUrl: http://127.0.0.1:${port}
  pagination: { strategy: page, size: 2 }
  cache: { mode: 'off' }
  streams:
    - { name: items, request: { path: /items, query: { since: "{{ window.from }}" } }, records: "$.data[*]", keyFields: [id], cursorField: updated_at }
    - { name: pinned, request: { path: /items, query: { since: "{{ window.from }}" } }, records: "$.data[*]", keyFields: [id], cursorField: updated_at, window: { start: '2026-01-01' } }
incremental: { cursorField: updated_at, overlapDays: 1 }
`,
  )
  return file
}

function pipeline(dir: string): string {
  const file = join(dir, 'p.yml')
  writeFileSync(
    file,
    `version: 1
pipeline: local
source:
  id: local-api
  type: rest
  baseUrl: http://127.0.0.1:${port}
  pagination: { strategy: page, size: 2 }
  cache: { mode: read-through, ttl: 1h }
  streams:
    - { name: items, request: { path: /items }, records: "$.data[*]", keyFields: [id], cursorField: updated_at }
incremental: { cursorField: updated_at, overlapDays: 1 }
`,
  )
  return file
}

/** Two streams off the same endpoint, to exercise the directory output path. */
function twoStreamPipeline(dir: string): string {
  const file = join(dir, 'two.yml')
  writeFileSync(
    file,
    `version: 1
pipeline: local
source:
  id: local-api
  type: rest
  baseUrl: http://127.0.0.1:${port}
  cache: { mode: read-through, ttl: 1h }
  streams:
    - { name: items, request: { path: /items }, records: "$.data[*]", keyFields: [id] }
    - { name: others, request: { path: /others }, records: "$.data[*]", keyFields: [id] }
`,
  )
  return file
}

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'portara-x-'))
}

describe('portara extract', () => {
  it('writes NDJSON, reports per stream, exits 0; a second run is served from cache', async () => {
    const dir = tmp()
    const out = join(dir, 'items.ndjson')
    const r1 = await portara([
      'extract',
      pipeline(dir),
      '--out',
      out,
      '--work-dir',
      join(dir, '.portara'),
      '--json',
    ])
    expect(r1.code).toBe(0)
    const rep = JSON.parse(r1.stdout)
    expect(rep.streams).toEqual([
      {
        name: 'items',
        out,
        rows: 2,
        batches: 2,
        cursor: { kind: 'timestamp', value: '2026-01-02' },
      },
    ])
    expect(rep.sourceId).toBe('local-api')
    expect(rep.type).toBe('rest')
    expect(rep.pipeline).toBe('local')
    expect(typeof rep.runId).toBe('string')
    expect(typeof rep.durationMs).toBe('number')

    const back = await collectNdjson(out)
    expect(back.rows.length).toBe(2)
    expect(back.complete).toBe(true)

    const before = hits
    const r2 = await portara([
      'extract',
      pipeline(dir),
      '--out',
      out,
      '--work-dir',
      join(dir, '.portara'),
      '--json',
    ])
    expect(r2.code).toBe(0)
    expect(hits).toBe(before)
    expect(JSON.parse(r2.stdout).cache.hits).toBe(2)
  })

  it('--cursor-file resumes and is rewritten with the end cursor', async () => {
    const dir = tmp()
    const cf = join(dir, 'cursors', 'cursors.json')
    const r = await portara([
      'extract',
      pipeline(dir),
      '--out',
      join(dir, 'a.ndjson'),
      '--work-dir',
      join(dir, '.portara'),
      '--cursor-file',
      cf,
      '--json',
    ])
    expect(r.code).toBe(0)
    expect(JSON.parse(readFileSync(cf, 'utf8'))).toEqual({
      items: { kind: 'timestamp', value: '2026-01-02' },
    })
    // A second run resumes from that cursor and rewrites it unchanged.
    const r2 = await portara([
      'extract',
      pipeline(dir),
      '--out',
      join(dir, 'a.ndjson'),
      '--work-dir',
      join(dir, '.portara'),
      '--cursor-file',
      cf,
      '--json',
    ])
    expect(r2.code).toBe(0)
    expect(JSON.parse(readFileSync(cf, 'utf8'))).toEqual({
      items: { kind: 'timestamp', value: '2026-01-02' },
    })
  })

  it('exits 2 with an io-keyword JSON report when the cursor file cannot be written', async () => {
    const dir = tmp()
    const roDir = join(dir, 'ro')
    mkdirSync(roDir)
    chmodSync(roDir, 0o500) // readable/listable, not writable: the read side (ENOENT-tolerant) succeeds, the post-extraction write does not.
    const cf = join(roDir, 'cursors.json')
    const r = await portara([
      'extract',
      pipeline(dir),
      '--out',
      join(dir, 'a.ndjson'),
      '--work-dir',
      join(dir, '.portara'),
      '--cursor-file',
      cf,
      '--json',
    ])
    expect(r.code).toBe(2)
    const rep = JSON.parse(r.stdout)
    expect(rep.ok).toBe(false)
    expect(rep.errors[0].keyword).toBe('io')
  })

  it('exits 2 when the cursor file is corrupt', async () => {
    const dir = tmp()
    const cf = join(dir, 'cursors.json')
    writeFileSync(cf, '{ not json')
    const r = await portara([
      'extract',
      pipeline(dir),
      '--out',
      join(dir, 'a.ndjson'),
      '--work-dir',
      join(dir, '.portara'),
      '--cursor-file',
      cf,
      '--json',
    ])
    expect(r.code).toBe(2)
    expect(JSON.parse(r.stdout).errors[0].keyword).toBe('io')
  })

  it('--out - streams NDJSON to stdout and the report to stderr', async () => {
    const dir = tmp()
    const r = await portara([
      'extract',
      pipeline(dir),
      '--out',
      '-',
      '--work-dir',
      join(dir, '.portara'),
      '--json',
    ])
    expect(r.code).toBe(0)
    const lines = r.stdout.trim().split('\n')
    const records = lines.map((l) => JSON.parse(l) as { type: string })
    expect(records[0]?.type).toBe('header')
    expect(records.at(-1)?.type).toBe('end')
    const last = r.stderr.trim().split('\n').at(-1) ?? '{}'
    expect(JSON.parse(last).ok).toBe(true)
  })

  it('writes one file per stream into --out <dir> when several are selected', async () => {
    const dir = tmp()
    const outDir = join(dir, 'ndjson')
    const r = await portara([
      'extract',
      twoStreamPipeline(dir),
      '--out',
      outDir,
      '--work-dir',
      join(dir, '.portara'),
      '--json',
    ])
    expect(r.code).toBe(0)
    const rep = JSON.parse(r.stdout)
    expect(rep.streams.map((s: { name: string; out: string }) => [s.name, s.out])).toEqual([
      ['items', join(outDir, 'items.ndjson')],
      ['others', join(outDir, 'others.ndjson')],
    ])
    expect((await collectNdjson(join(outDir, 'others.ndjson'))).complete).toBe(true)
  })

  it('--stream selects one of several streams', async () => {
    const dir = tmp()
    const out = join(dir, 'only.ndjson')
    const r = await portara([
      'extract',
      twoStreamPipeline(dir),
      '--out',
      out,
      '--work-dir',
      join(dir, '.portara'),
      '--stream',
      'others',
      '--json',
    ])
    expect(r.code).toBe(0)
    expect(JSON.parse(r.stdout).streams.map((s: { name: string }) => s.name)).toEqual(['others'])
  })

  it('--stream b --stream a blocks the streams in the order given, deduped', async () => {
    const dir = tmp()
    const r = await portara([
      'extract',
      twoStreamPipeline(dir),
      '--out',
      '-',
      '--work-dir',
      join(dir, '.portara'),
      '--stream',
      'others',
      '--stream',
      'items',
      '--stream',
      'others',
      '--json',
    ])
    expect(r.code).toBe(0)
    const last = r.stderr.trim().split('\n').at(-1) ?? '{}'
    const rep = JSON.parse(last) as { streams: { name: string }[] }
    expect(rep.streams.map((s) => s.name)).toEqual(['others', 'items'])
    // NDJSON on stdout carries two header/end blocks, one per stream, in the
    // same order — the blocking itself, not just the report, honours it.
    const headers = r.stdout
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { type: string; stream?: { name: string } })
      .filter((r) => r.type === 'header')
    expect(headers.map((h) => h.stream?.name)).toEqual(['others', 'items'])
  })

  it('exits 2 with an io-keyword JSON report when --out is an existing file and several streams are selected', async () => {
    const dir = tmp()
    const outAsFile = join(dir, 'blocked')
    writeFileSync(outAsFile, 'not a directory')
    const r = await portara([
      'extract',
      twoStreamPipeline(dir),
      '--out',
      outAsFile,
      '--work-dir',
      join(dir, '.portara'),
      '--json',
    ])
    expect(r.code).toBe(2)
    const rep = JSON.parse(r.stdout)
    expect(rep.ok).toBe(false)
    expect(rep.errors[0].keyword).toBe('io')
  })

  it('--verbose logs to stderr and still ends with the report line', async () => {
    const dir = tmp()
    const r = await portara([
      'extract',
      pipeline(dir),
      '--out',
      '-',
      '--work-dir',
      join(dir, '.portara'),
      '--verbose',
      '--json',
    ])
    expect(r.code).toBe(0)
    const lines = r.stderr.trim().split('\n')
    expect(lines.length).toBeGreaterThan(1)
    expect(JSON.parse(lines.at(-1) ?? '{}').ok).toBe(true)
  })

  it('exits 2 for an unknown --stream name and lists the available ones', async () => {
    const dir = tmp()
    const r = await portara([
      'extract',
      pipeline(dir),
      '--out',
      join(dir, 'a.ndjson'),
      '--work-dir',
      join(dir, '.portara'),
      '--stream',
      'nope',
      '--json',
    ])
    expect(r.code).toBe(2)
    const rep = JSON.parse(r.stdout)
    expect(rep.ok).toBe(false)
    expect(rep.errors[0].message).toMatch(/items/)
  })

  it('--since 50d starts the window 50 days back and reports it', async () => {
    const dir = tmp()
    urls.length = 0
    const daysAgo = (): string => new Date(Date.now() - 50 * 86_400_000).toISOString().slice(0, 10)
    const before = daysAgo()
    const r = await portara([
      'extract',
      sincePipeline(dir),
      '--out',
      join(dir, 'a.ndjson'),
      '--work-dir',
      join(dir, '.portara'),
      '--since',
      '50d',
      '--json',
    ])
    const after = daysAgo()
    expect(r.code).toBe(0)
    // Either side of a UTC midnight crossed during the spawn is acceptable.
    const from = JSON.parse(r.stdout).window.from as string
    expect([before, after]).toContain(from)
    expect(urls[0]).toContain(`since=${from}`)
    expect(JSON.parse(r.stdout).window).toEqual({ since: '50d', from })
  })

  it('--since overrides the cursor for the read and the cursor file is rewritten', async () => {
    const dir = tmp()
    const cf = join(dir, 'cursors.json')
    writeFileSync(cf, JSON.stringify({ items: { kind: 'timestamp', value: '2026-01-03' } }))
    urls.length = 0
    const r = await portara([
      'extract',
      sincePipeline(dir),
      '--out',
      join(dir, 'a.ndjson'),
      '--work-dir',
      join(dir, '.portara'),
      '--cursor-file',
      cf,
      '--since',
      '2025-12-01',
      '--json',
    ])
    expect(r.code).toBe(0)
    expect(urls[0]).toContain('since=2025-12-01')
    expect(JSON.parse(readFileSync(cf, 'utf8'))).toEqual({
      items: { kind: 'timestamp', value: '2026-01-02' },
    })
  })

  it('--since keeps the cursor-file entry when the backfill reads no rows', async () => {
    const dir = tmp()
    const cf = join(dir, 'cursors.json')
    writeFileSync(cf, JSON.stringify({ items: { kind: 'timestamp', value: '2026-01-03' } }))
    const r = await portara([
      'extract',
      sincePipeline(dir),
      '--out',
      join(dir, 'a.ndjson'),
      '--work-dir',
      join(dir, '.portara'),
      '--cursor-file',
      cf,
      '--since',
      '2026-06-01',
      '--json',
    ])
    expect(r.code).toBe(0)
    const rep = JSON.parse(r.stdout)
    expect(rep.streams[0].rows).toBe(0)
    expect(rep.streams[0].cursor.kind).toBe('none')
    expect(rep.window).toEqual({ since: '2026-06-01', from: '2026-06-01' })
    expect(JSON.parse(readFileSync(cf, 'utf8'))).toEqual({
      items: { kind: 'timestamp', value: '2026-01-03' },
    })
  })

  it('exits 2 for --since on an engine with no window start', async () => {
    const d = mkdtempSync(join(tmpdir(), 'portara-since-csv-'))
    mkdirSync(join(d, 'data'))
    writeFileSync(join(d, 'data', 'a.csv'), 'id,name\n1,Ada\n')
    copyFileSync(join(fixtures, 'csv-local.yml'), join(d, 'p.yml'))
    const r = await portara(
      ['extract', 'p.yml', '--out', 'out.ndjson', '--since', '10d', '--json'],
      {},
      d,
    )
    expect(r.code).toBe(2)
    const err = JSON.parse(r.stdout).errors[0]
    expect(err.keyword).toBe('usage')
    expect(err.message).toBe(
      '--since: csv has no window start (only API sources with an incremental window support backfills)',
    )
  })

  it('exits 2 for --since when a selected stream fixes its own window.start', async () => {
    const dir = tmp()
    hits = 0
    const r = await portara([
      'extract',
      windowStartPipeline(dir),
      '--out',
      join(dir, 'a.ndjson'),
      '--work-dir',
      join(dir, '.portara'),
      '--since',
      '10d',
      '--json',
    ])
    expect(r.code).toBe(2)
    const err = JSON.parse(r.stdout).errors[0]
    expect(err.keyword).toBe('usage')
    expect(err.message).toBe(
      '--since: stream pinned fixes its own window start (window.start); remove it from the stream to backfill with --since',
    )
    expect(hits).toBe(0)
  })

  it('--since reads a stream without window.start when it is the one selected', async () => {
    const dir = tmp()
    const r = await portara([
      'extract',
      windowStartPipeline(dir),
      '--stream',
      'items',
      '--out',
      join(dir, 'a.ndjson'),
      '--work-dir',
      join(dir, '.portara'),
      '--since',
      '10d',
      '--json',
    ])
    expect(r.code, r.stdout + r.stderr).toBe(0)
  })

  it('a stream with window.start still runs without --since', async () => {
    const dir = tmp()
    const r = await portara([
      'extract',
      windowStartPipeline(dir),
      '--out',
      join(dir, 'a.ndjson'),
      '--work-dir',
      join(dir, '.portara'),
      '--json',
    ])
    expect(r.code, r.stdout + r.stderr).toBe(0)
    expect(JSON.parse(r.stdout).streams.map((x: { name: string }) => x.name)).toEqual([
      'items',
      'pinned',
    ])
  })

  it('exits 2 for a --since date after today', async () => {
    const dir = tmp()
    const r = await portara([
      'extract',
      sincePipeline(dir),
      '--out',
      join(dir, 'a.ndjson'),
      '--since',
      '2999-01-01',
      '--json',
    ])
    expect(r.code).toBe(2)
    const err = JSON.parse(r.stdout).errors[0]
    expect(err.keyword).toBe('usage')
    expect(err.message).toMatch(/after today/)
  })

  it('exits 2 with a usage-keyword report for an unparseable --since', async () => {
    const dir = tmp()
    const r = await portara([
      'extract',
      sincePipeline(dir),
      '--out',
      join(dir, 'a.ndjson'),
      '--since',
      'bad',
      '--json',
    ])
    expect(r.code).toBe(2)
    const err = JSON.parse(r.stdout).errors[0]
    expect(err.keyword).toBe('usage')
    expect(err.message).toMatch(/YYYY-MM-DD.*<N>d/)
  })

  it('exits 2 for an unknown --cache mode', async () => {
    const dir = tmp()
    const r = await portara([
      'extract',
      pipeline(dir),
      '--out',
      join(dir, 'a.ndjson'),
      '--cache',
      'sometimes',
      '--json',
    ])
    expect(r.code).toBe(2)
    expect(JSON.parse(r.stdout).errors[0].keyword).toBe('usage')
  })

  it('exits 4 with instructions when the authorisation is missing (no I/O)', async () => {
    const dir = tmp()
    const out = join(dir, 'rows.ndjson')
    const r = await portara([
      'extract',
      join(fixtures, 'fixture-auth-expired.yml'),
      '--out',
      out,
      '--work-dir',
      join(dir, '.portara'),
      '--json',
    ])
    expect(r.code, r.stdout + r.stderr).toBe(4)
    const rep = JSON.parse(r.stdout)
    expect(rep.ok).toBe(false)
    expect(rep.errors[0].keyword).toBe('auth')
    expect(rep.instructions).toMatch(/portara auth/)
    expect(existsSync(out)).toBe(false)
  })

  it('exits 2 in replay mode when nothing is cached', async () => {
    const dir = tmp()
    const r = await portara([
      'extract',
      pipeline(dir),
      '--out',
      join(dir, 'a.ndjson'),
      '--work-dir',
      join(dir, '.portara'),
      '--cache',
      'replay',
      '--json',
    ])
    expect(r.code).toBe(2)
    expect(JSON.parse(r.stdout).errors[0].keyword).toBe('replay')
  })

  it('exits 3 for an unknown connector type', async () => {
    const r = await portara(['extract', join(fixtures, 'unknown-type.yml'), '--out', '-', '--json'])
    expect(r.code).toBe(3)
    expect(JSON.parse(r.stderr).errors[0].path).toBe('/source/type')
  })

  it('exits 3 when the connector config is invalid', async () => {
    const dir = tmp()
    const r = await portara([
      'extract',
      join(fixtures, 'rest-bad-auth.yml'),
      '--out',
      join(dir, 'a.ndjson'),
      '--json',
    ])
    expect(r.code).toBe(3)
    expect(JSON.parse(r.stdout).errors.map((e: { path: string }) => e.path)).toEqual(
      expect.arrayContaining(['/source/auth/strategy']),
    )
  })

  it('exits 3 when a postgres source refuses its config at create (SqlSourceConfigError)', async () => {
    const dir = tmp()
    const r = await portara([
      'extract',
      join(fixtures, 'postgres-source-schema-clash.yml'),
      '--out',
      join(dir, 'a.ndjson'),
      '--work-dir',
      join(dir, '.portara'),
      '--json',
    ])
    expect(r.code, r.stdout + r.stderr).toBe(3)
    const err = JSON.parse(r.stdout).errors[0]
    expect(err.keyword).toBe('config')
    expect(err.message).toMatch(/qualified with a schema other than schema: app/)
  })

  it('exits 2 when --out is a directory and one stream is selected', async () => {
    const dir = tmp()
    const out = join(dir, 'outdir')
    mkdirSync(out, { recursive: true })
    const r = await portara([
      'extract',
      pipeline(dir),
      '--out',
      out,
      '--work-dir',
      join(dir, '.portara'),
      '--json',
    ])
    expect(r.code).toBe(2)
    const rep = JSON.parse(r.stdout)
    expect(rep.ok).toBe(false)
    expect(rep.errors[0].keyword).toBe('io')
    expect(rep.errors[0].message).toMatch(/--out must be a file path/)
  })

  it('exits 2 when the --out file cannot be opened (unwritable directory)', async () => {
    const dir = tmp()
    const roDir = join(dir, 'ro-out')
    mkdirSync(roDir)
    chmodSync(roDir, 0o500) // listable, not writable: opening the sink fails with EACCES.
    const r = await portara([
      'extract',
      pipeline(dir),
      '--out',
      join(roDir, 'a.ndjson'),
      '--work-dir',
      join(dir, '.portara'),
      '--json',
    ])
    expect(r.code).toBe(2)
    expect(JSON.parse(r.stdout).errors[0].keyword).toBe('io')
  })

  it('exits 2 when the pipeline file cannot be read', async () => {
    const dir = tmp()
    const r = await portara([
      'extract',
      join(dir, 'nope.yml'),
      '--out',
      join(dir, 'a.ndjson'),
      '--json',
    ])
    expect(r.code).toBe(2)
    expect(JSON.parse(r.stdout).errors[0].keyword).toBe('io')
  })
})

describe('parseSince', () => {
  const now = new Date('2026-09-24T23:30:00Z')
  it('turns <N>d into today (UTC) minus N days', () => {
    expect(parseSince('50d', now)).toBe('2026-08-05')
    expect(parseSince('0d', now)).toBe('2026-09-24')
  })
  it('passes an ISO date or date-time through unchanged', () => {
    expect(parseSince('2026-01-01', now)).toBe('2026-01-01')
    expect(parseSince('2026-01-01T10:00:00Z', now)).toBe('2026-01-01T10:00:00Z')
  })
  it('throws on a date after today (UTC), and accepts today', () => {
    expect(() => parseSince('2026-09-25', now)).toThrow(
      '--since: 2026-09-25 is after today (2026-09-24 UTC)',
    )
    expect(() => parseSince('2026-09-25T00:00:00Z', now)).toThrow(/after today/)
    expect(parseSince('2026-09-24', now)).toBe('2026-09-24')
    expect(parseSince('2026-09-24T23:59:00Z', now)).toBe('2026-09-24T23:59:00Z')
  })
  it('throws on anything else', () => {
    for (const bad of ['bad', '', '5', '5w', '2026-13-45', '-3d'])
      expect(() => parseSince(bad, now)).toThrow(/expected YYYY-MM-DD/)
  })
})
