import { collectNdjson, NdjsonSink } from '@portara-io/core'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { fixtures, portara } from './helpers.js'

const parse = (s: string): Record<string, unknown> => JSON.parse(s) as Record<string, unknown>

const PIPELINE = (transforms: string, extra = ''): string => `version: 1
pipeline: acme-csv
source:
  id: local-csv
  type: csv
  path: ./data/*.csv
  fields: { id: { type: integer } }
key: { fields: [id] }
schema: { mode: infer, sampleRows: 100 }
${extra}${transforms}`

const TRANSFORMS = `transforms:
  - map:
      amount: { cast: decimal }
  - rules:
      - when: "name|lower|contains('ada')"
        set: { tag: pioneer }
      - when: 'true'
        set: { tag: other }
`

/** A project with a CSV already extracted to rows.ndjson. */
async function project(csv: string, yaml = PIPELINE(TRANSFORMS)): Promise<string> {
  const d = mkdtempSync(join(tmpdir(), 'portara-transform-'))
  mkdirSync(join(d, 'data'))
  writeFileSync(join(d, 'data', 'a.csv'), csv)
  writeFileSync(join(d, 'p.yml'), yaml)
  const ex = await portara(['extract', 'p.yml', '--out', 'rows.ndjson', '--json'], {}, d)
  expect(ex.code, ex.stdout + ex.stderr).toBe(0)
  return d
}

const GOOD = 'id,name,amount\n1,Ada,10.5\n2,Grace,7\n'
const POISON = 'id,name,amount\n1,Ada,10.5\n2,Grace,twelve\n3,Linus,3\n'

describe('portara transform', () => {
  it('refuses --out equal to --in (exit 2) and leaves the input untouched', async () => {
    const d = await project(GOOD)
    const before = readFileSync(join(d, 'rows.ndjson'))
    for (const args of [
      ['--out', 'rows.ndjson'],
      ['--out', 'clean.ndjson', '--failed', 'rows.ndjson'],
      ['--out', 'same.ndjson', '--failed', './same.ndjson'],
    ]) {
      const r = await portara(
        ['transform', 'p.yml', '--in', 'rows.ndjson', ...args, '--json'],
        {},
        d,
      )
      expect(r.code, r.stdout + r.stderr).toBe(2)
      expect(readFileSync(join(d, 'rows.ndjson')).equals(before)).toBe(true)
    }
  })
  it('transforms rows, keeps keys, writes a complete empty failed stream, reports', async () => {
    const d = await project(GOOD)
    const r = await portara(
      ['transform', 'p.yml', '--in', 'rows.ndjson', '--out', 'clean.ndjson', '--json'],
      {},
      d,
    )
    expect(r.code, r.stdout + r.stderr).toBe(0)
    const src = await collectNdjson(join(d, 'rows.ndjson'))
    const clean = await collectNdjson(join(d, 'clean.ndjson'))
    expect(clean.complete).toBe(true)
    expect(clean.rows.map((x) => x.meta.idempotencyKey)).toEqual(
      src.rows.map((x) => x.meta.idempotencyKey),
    )
    expect(clean.rows.map((x) => x.payload['tag'])).toEqual(['pioneer', 'other'])
    const failed = await collectNdjson(join(d, 'clean.failed.ndjson'))
    expect(failed.complete).toBe(true)
    expect(failed.failures).toEqual([])
    const report = parse(r.stdout) as {
      ok: boolean
      runId: string
      sourceId: string
      rows: unknown
      steps: { id: string; kind: string }[]
      cursor: { kind: string }
      failed: string
    }
    expect(report.ok).toBe(true)
    expect(report.sourceId).toBe('local-csv')
    expect(report.rows).toEqual({ read: 2, ok: 2, failed: 0, dropped: 0 })
    expect(report.steps.map((s) => s.id)).toEqual(['0:map', '1:rules'])
    expect(report.cursor.kind).toBe('file-watermark')
    expect(report.failed).toBe('clean.failed.ndjson')
  })

  it('derives the failed path: no .ndjson suffix appends; explicit --failed wins', async () => {
    const d = await project(GOOD)
    const a = await portara(['transform', 'p.yml', '--in', 'rows.ndjson', '--out', 'clean'], {}, d)
    expect(a.code, a.stderr).toBe(0)
    expect(readFileSync(join(d, 'clean.failed.ndjson'), 'utf8')).toContain('"type":"end"')
    const b = await portara(
      ['transform', 'p.yml', '--in', 'rows.ndjson', '--out', 'c2.ndjson', '--failed', 'bad.x'],
      {},
      d,
    )
    expect(b.code, b.stderr).toBe(0)
    expect(readFileSync(join(d, 'bad.x'), 'utf8')).toContain('"type":"end"')
  })

  it('a poison row goes to the failed stream with its step id; exit stays 0', async () => {
    const d = await project(POISON)
    const r = await portara(
      ['transform', 'p.yml', '--in', 'rows.ndjson', '--out', 'clean.ndjson', '--json'],
      {},
      d,
    )
    expect(r.code, r.stdout + r.stderr).toBe(0)
    const failed = await collectNdjson(join(d, 'clean.failed.ndjson'))
    expect(failed.failures).toHaveLength(1)
    expect(failed.failures[0]?.stepId).toBe('0:map')
    const report = parse(r.stdout) as { rows: { ok: number; failed: number } }
    expect(report.rows).toMatchObject({ ok: 2, failed: 1 })
  })

  it('--max-row-errors 0 aborts: exit 1, aborted, no end records', async () => {
    const d = await project(POISON)
    const r = await portara(
      [
        'transform',
        'p.yml',
        '--in',
        'rows.ndjson',
        '--out',
        'clean.ndjson',
        '--max-row-errors',
        '0',
        '--json',
      ],
      {},
      d,
    )
    expect(r.code, r.stdout + r.stderr).toBe(1)
    const report = parse(r.stdout) as { ok: boolean; aborted: boolean; rows: { failed: number } }
    expect(report.ok).toBe(false)
    expect(report.aborted).toBe(true)
    expect(report.rows.failed).toBe(1)
    for (const f of ['clean.ndjson', 'clean.failed.ndjson']) {
      expect((await collectNdjson(join(d, f), { tolerateTruncation: true })).complete).toBe(false)
    }
  })

  it('exceptions.maxRowErrors applies when the flag is absent; the flag overrides it', async () => {
    const d = await project(POISON, PIPELINE(TRANSFORMS, 'exceptions: { maxRowErrors: 0 }\n'))
    const a = await portara(
      ['transform', 'p.yml', '--in', 'rows.ndjson', '--out', 'a.ndjson', '--json'],
      {},
      d,
    )
    expect(a.code).toBe(1)
    const b = await portara(
      ['transform', 'p.yml', '--in', 'rows.ndjson', '--out', 'b.ndjson', '--max-row-errors', '5'],
      {},
      d,
    )
    expect(b.code).toBe(0)
  })

  it('a truncated input exits 3', async () => {
    const d = await project(GOOD)
    const sink = await NdjsonSink.open(join(d, 'trunc.ndjson'))
    await sink.header({
      runId: 'r',
      sourceId: 's',
      stream: { name: 'x', supportsIncremental: false },
    })
    await sink.close()
    const r = await portara(
      ['transform', 'p.yml', '--in', 'trunc.ndjson', '--out', 'o.ndjson', '--json'],
      {},
      d,
    )
    expect(r.code, r.stdout).toBe(3)
    expect((parse(r.stdout) as { ok: boolean }).ok).toBe(false)
  })

  it('a missing --in exits 2; an unwritable --out exits 2', async () => {
    const d = await project(GOOD)
    const a = await portara(
      ['transform', 'p.yml', '--in', 'nope.ndjson', '--out', 'o.ndjson'],
      {},
      d,
    )
    expect(a.code).toBe(2)
    const b = await portara(
      ['transform', 'p.yml', '--in', 'rows.ndjson', '--out', 'data/a.csv/x.ndjson'],
      {},
      d,
    )
    expect(b.code).toBe(2)
  })

  it('an unknown step kind exits 3 with a /transforms/0 pointer', async () => {
    const d = await project(GOOD)
    writeFileSync(join(d, 'p.yml'), PIPELINE('transforms:\n  - nope: {}\n'))
    const r = await portara(
      ['transform', 'p.yml', '--in', 'rows.ndjson', '--out', 'o.ndjson', '--json'],
      {},
      d,
    )
    expect(r.code, r.stdout).toBe(3)
    const errors = (parse(r.stdout) as { errors: { path: string }[] }).errors
    expect(errors.some((e) => e.path.startsWith('/transforms/0'))).toBe(true)
  })

  it('an unreadable pipeline exits 2; a bad --max-row-errors exits 2', async () => {
    const d = await project(GOOD)
    const a = await portara(['transform', 'gone.yml', '--in', 'rows.ndjson', '--out', 'o'], {}, d)
    expect(a.code).toBe(2)
    const b = await portara(
      ['transform', 'p.yml', '--in', 'rows.ndjson', '--out', 'o', '--max-row-errors', 'x'],
      {},
      d,
    )
    expect(b.code).toBe(2)
  })

  it('a pipeline that passes the schema but fails compilation exits 3 at /transforms/0', async () => {
    const d = await project(GOOD)
    writeFileSync(
      join(d, 'p.yml'),
      PIPELINE("transforms:\n  - map:\n      x: { expression: '1 +' }\n"),
    )
    const r = await portara(
      ['transform', 'p.yml', '--in', 'rows.ndjson', '--out', 'o.ndjson', '--json'],
      {},
      d,
    )
    expect(r.code, r.stdout + r.stderr).toBe(3)
    const report = parse(r.stdout) as { ok: boolean; errors: { path: string }[] }
    expect(report.ok).toBe(false)
    expect(report.errors[0]?.path.startsWith('/transforms/0')).toBe(true)
  })

  it('an input containing failed records exits 3', async () => {
    const d = await project(POISON)
    const first = await portara(
      ['transform', 'p.yml', '--in', 'rows.ndjson', '--out', 'clean.ndjson'],
      {},
      d,
    )
    expect(first.code).toBe(0)
    const r = await portara(
      ['transform', 'p.yml', '--in', 'clean.failed.ndjson', '--out', 'o.ndjson', '--json'],
      {},
      d,
    )
    expect(r.code, r.stdout + r.stderr).toBe(3)
  })

  it('a script that re-keys a row is a contract violation: exit 1', async () => {
    const d = await project(GOOD)
    writeFileSync(
      join(d, 'rekey.mjs'),
      `export async function apply(rows) {
  return {
    ok: rows.map((r) => ({ ...r, meta: { ...r.meta, idempotencyKey: 'tampered' } })),
    failed: [],
  }
}
`,
    )
    writeFileSync(join(d, 'p.yml'), PIPELINE('transforms:\n  - script: ./rekey.mjs\n'))
    const r = await portara(
      ['transform', 'p.yml', '--in', 'rows.ndjson', '--out', 'o.ndjson', '--json'],
      {},
      d,
    )
    expect(r.code, r.stdout + r.stderr).toBe(1)
    expect((parse(r.stdout) as { ok: boolean }).ok).toBe(false)
  })

  it('an empty transforms block is the identity', async () => {
    const d = await project(GOOD, PIPELINE(''))
    const r = await portara(
      ['transform', 'p.yml', '--in', 'rows.ndjson', '--out', 'o.ndjson'],
      {},
      d,
    )
    expect(r.code, r.stderr).toBe(0)
    const a = await collectNdjson(join(d, 'rows.ndjson'))
    const b = await collectNdjson(join(d, 'o.ndjson'))
    expect(b.rows).toEqual(a.rows)
  })

  it('the same transform twice is byte-identical', async () => {
    const d = await project(POISON)
    for (const n of ['one', 'two']) {
      const r = await portara(
        ['transform', 'p.yml', '--in', 'rows.ndjson', '--out', `${n}.ndjson`],
        {},
        d,
      )
      expect(r.code).toBe(0)
    }
    for (const suffix of ['.ndjson', '.failed.ndjson']) {
      expect(readFileSync(join(d, `one${suffix}`), 'utf8')).toBe(
        readFileSync(join(d, `two${suffix}`), 'utf8'),
      )
    }
  })

  it('--out - streams NDJSON on stdout and a compact report on stderr', async () => {
    const d = await project(GOOD)
    const r = await portara(
      ['transform', 'p.yml', '--in', 'rows.ndjson', '--out', '-', '--json'],
      {},
      d,
    )
    expect(r.code, r.stderr).toBe(0)
    const lines = r.stdout.trim().split('\n')
    expect(lines.every((l) => (JSON.parse(l) as { type?: string }).type !== undefined)).toBe(true)
    expect(lines.at(-1)).toContain('"type":"end"')
    const errLines = r.stderr.trim().split('\n')
    expect(errLines).toHaveLength(1)
    expect((parse(errLines[0] ?? '') as { ok: boolean }).ok).toBe(true)
    expect(readFileSync(join(d, 'failed.ndjson'), 'utf8')).toContain('"type":"end"')
  })
})

describe('portara transform: llm-classify', () => {
  /** A copy of fixtures/llm in a fresh directory, so a run's cache and outputs stay out of the repo. */
  const llmProject = (): string => {
    const d = mkdtempSync(join(tmpdir(), 'portara-transform-llm-'))
    cpSync(join(fixtures, 'llm'), d, { recursive: true })
    return d
  }
  const run = (d: string, out: string, work: string, env: Record<string, string> = {}) =>
    portara(
      [
        'transform',
        join(d, 'pipeline.yml'),
        '--in',
        join(d, 'in.ndjson'),
        '--out',
        join(d, out),
        '--work-dir',
        join(d, work),
        '--json',
      ],
      env,
    )

  it('with PORTARA_LLM_FIXTURE classifies, reports llm in --json, and a rerun makes zero calls', async () => {
    const d = llmProject()
    const answers = join(d, 'answers.json')
    const r1 = await run(d, 'out1.ndjson', 'work', { PORTARA_LLM_FIXTURE: answers })
    expect(r1.code, r1.stdout + r1.stderr).toBe(0)
    const j1 = parse(r1.stdout) as { llm: Record<string, number>; steps: { kind: string }[] }
    expect(j1.llm['calls']).toBeGreaterThan(0)
    expect(j1.steps[1]?.kind).toBe('llm-classify')
    const clean = await collectNdjson(join(d, 'out1.ndjson'))
    expect(clean.rows.map((x) => x.payload['category'])).toEqual([
      'Groceries',
      'Travel',
      'Salary',
      'Groceries',
    ])

    const r2 = await run(d, 'out2.ndjson', 'work', { PORTARA_LLM_FIXTURE: answers })
    expect(r2.code, r2.stdout + r2.stderr).toBe(0)
    expect((parse(r2.stdout) as { llm: unknown }).llm).toMatchObject({
      calls: 0,
      cacheHits: j1.llm['sent'],
    })
    expect(readFileSync(join(d, 'out1.ndjson'), 'utf8')).toBe(
      readFileSync(join(d, 'out2.ndjson'), 'utf8'),
    )
  })

  it('prints the llm line in the human report and resolves a relative fixture path against the cwd', async () => {
    const d = llmProject()
    const r = await portara(
      ['transform', 'pipeline.yml', '--in', 'in.ndjson', '--out', 'out.ndjson'],
      { PORTARA_LLM_FIXTURE: './answers.json' },
      d,
    )
    expect(r.code, r.stdout + r.stderr).toBe(0)
    expect(r.stdout).toMatch(
      /^ {2}llm {2}\d+ calls · \d+ cached · \d+ sent · \d+ unclassified · ~\$\S+$/m,
    )
    expect(r.stdout).not.toContain('calls failed')
  })

  it('exits 3 on an unreadable fixture file', async () => {
    const d = llmProject()
    const r = await run(d, 'out.ndjson', 'work', { PORTARA_LLM_FIXTURE: join(d, 'missing.json') })
    expect(r.code, r.stdout + r.stderr).toBe(3)
    expect((parse(r.stdout) as { errors: { keyword: string }[] }).errors[0]?.keyword).toBe('config')
  })

  it('exits 4 with instructions when there is no key and no fixture', async () => {
    const d = llmProject()
    const r = await run(d, 'out.ndjson', 'work')
    expect(r.code, r.stdout + r.stderr).toBe(4)
    const j = parse(r.stdout) as { ok: boolean; errors: { keyword: string; message: string }[] }
    expect(j.ok).toBe(false)
    expect(j.errors[0]?.keyword).toBe('auth')
    expect(r.stdout).toContain('ANTHROPIC_API_KEY')
  })

  it('exits 3 on a forbidden send field', async () => {
    const d = llmProject()
    const yml = readFileSync(join(d, 'pipeline.yml'), 'utf8').replace(
      'send: [merchant, amount]',
      'send: [iban]',
    )
    writeFileSync(join(d, 'pipeline.yml'), yml)
    const r = await run(d, 'out.ndjson', 'work')
    expect(r.code, r.stdout + r.stderr).toBe(3)
    const j = parse(r.stdout) as { errors: { keyword: string }[] }
    expect(j.errors.some((e) => e.keyword === 'forbidden')).toBe(true)
  })
})
