import { buildPdf } from '@portara-io/testkit'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { examples, fixtures, portara } from './helpers.js'

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'portara-files-cli-'))
}
function project(csv: string): string {
  const d = tmp()
  mkdirSync(join(d, 'data'))
  writeFileSync(join(d, 'data', 'a.csv'), csv)
  copyFileSync(join(fixtures, 'csv-local.yml'), join(d, 'p.yml'))
  return d
}
const parse = (s: string): Record<string, unknown> => JSON.parse(s) as Record<string, unknown>

describe('extract with the csv engine', () => {
  it('extracts, writes a file-watermark cursor, and reads zero rows on the second run', async () => {
    const d = project('id,name\n1,Ada\n2,Grace\n')
    const args = [
      'extract',
      'p.yml',
      '--cursor-file',
      'cursors.json',
      '--work-dir',
      '.portara',
      '--json',
    ]
    const first = await portara([...args, '--out', 'out.ndjson'], {}, d)
    expect(first.code, first.stdout + first.stderr).toBe(0)
    const report = parse(first.stdout) as {
      streams: { rows: number; cursor: { kind: string } }[]
      files: unknown
      rows: unknown
    }
    expect(report.streams[0]?.rows).toBe(2)
    expect(report.streams[0]?.cursor.kind).toBe('file-watermark')
    expect(report.files).toEqual({ matched: 1, read: 1, skipped: 0, withRejects: 0 })
    expect(report.rows).toEqual({ emitted: 2, empty: 0, rejected: 0 })
    const second = await portara([...args, '--out', 'out2.ndjson'], {}, d)
    expect((parse(second.stdout) as { streams: { rows: number }[] }).streams[0]?.rows).toBe(0)
    const cursors = parse(readFileSync(join(d, 'cursors.json'), 'utf8')) as {
      'local-csv': { value: unknown[] }
    }
    expect(cursors['local-csv'].value.length).toBe(1)
  })
  it('--cache on a file engine is a usage error', async () => {
    const d = project('id\n1\n')
    const r = await portara(
      ['extract', 'p.yml', '--out', 'o.ndjson', '--cache', 'replay', '--json'],
      {},
      d,
    )
    expect(r.code).toBe(2)
    expect((parse(r.stdout) as { errors: { message: string }[] }).errors[0]?.message).toContain(
      'no response cache',
    )
  })
  it('a parse failure exits 1 with the file, row and column', async () => {
    const d = project('id\nx\n')
    const r = await portara(['extract', 'p.yml', '--out', 'o.ndjson', '--json'], {}, d)
    expect(r.code).toBe(1)
    expect(
      (parse(r.stdout) as { errors: { keyword: string; message: string }[] }).errors[0],
    ).toMatchObject({
      keyword: 'extraction',
      message: expect.stringContaining('a.csv row 2 column "id"') as string,
    })
  })
  it('no matching file exits 2', async () => {
    const d = tmp()
    mkdirSync(join(d, 'data'))
    copyFileSync(join(fixtures, 'csv-local.yml'), join(d, 'p.yml'))
    const r = await portara(['extract', 'p.yml', '--out', 'o.ndjson', '--json'], {}, d)
    expect(r.code).toBe(2)
  })
  it('the human report shows file counters instead of cache counters', async () => {
    const d = project('id\n1\n')
    const r = await portara(['extract', 'p.yml', '--out', 'o.ndjson'], {}, d)
    expect(r.code).toBe(0)
    expect(r.stdout).toContain('files 1 matched / 1 read / 0 skipped')
    expect(r.stdout).not.toContain('cache')
  })
  it('validate accepts the file-engine examples', async () => {
    for (const f of [
      'csv-to-postgres.yml',
      'xlsx-generic.yml',
      'csv-field-map.yml',
      'flr-generic.yml',
      'xml-generic.yml',
      'pdf-generic.yml',
      'transform-orders.yml',
      'transform-classify.yml',
    ]) {
      const r = await portara(['validate', join(examples, f), '--json'], {
        PG_URL: 'postgres://x',
        PORTARA_PG_URL: 'postgres://x',
      })
      expect(r.code, f + r.stdout).toBe(0)
    }
  })
})

function projectWith(files: Record<string, string | Uint8Array>, pipeline: string): string {
  const d = tmp()
  mkdirSync(join(d, 'data'))
  for (const [name, body] of Object.entries(files)) writeFileSync(join(d, 'data', name), body)
  writeFileSync(join(d, 'p.yml'), pipeline)
  return d
}
const run = (d: string, extra: string[] = []) =>
  portara(['extract', 'p.yml', '--out', 'o.ndjson', '--work-dir', '.portara', ...extra], {}, d)

describe('extract with the M2.5 formats', () => {
  it('flr: reports skipped records', async () => {
    const d = projectWith(
      { 'a.txt': 'HDR       \nD0001Ada  \nD0002Bob  \nTRL       \n' },
      `version: 1
pipeline: flr-local
source:
  id: flr-local
  type: flr
  path: ./data/*.txt
  options:
    skipLines: 1
    skipFooterLines: 1
    columns:
      - { name: id, start: 2, length: 4 }
      - { name: name, start: 6, length: 5 }
key: { fields: [id] }
`,
    )
    const json = await run(d, ['--json'])
    expect(json.code, json.stdout + json.stderr).toBe(0)
    expect((parse(json.stdout) as { rows: unknown }).rows).toEqual({
      emitted: 2,
      empty: 0,
      rejected: 0,
      skipped: 2,
    })
    const text = await run(d)
    expect(text.stdout).toContain('rows 2 emitted / 0 rejected / 2 skipped')
  })
  it('xml with a fieldMap', async () => {
    const d = projectWith(
      { 'a.xml': '<Orders><Order id="1"><Total>5.00</Total></Order><Order id="2"/></Orders>' },
      `version: 1
pipeline: xml-local
source:
  id: xml-local
  type: xml
  path: ./data/*.xml
  options: { records: Orders/Order }
  fields: { Total: { type: decimal } }
  fieldMap:
    orderId: '@id'
    total: Total
key: { fields: [orderId] }
`,
    )
    const r = await run(d, ['--json'])
    expect(r.code, r.stdout + r.stderr).toBe(0)
    const rows = readFileSync(join(d, 'o.ndjson'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { type: string; row?: { payload: unknown } })
      .filter((l) => l.type === 'row')
      .map((l) => l.row?.payload)
    expect(rows).toEqual([
      { orderId: '1', total: '5.00' },
      { orderId: '2', total: null },
    ])
  })
  it('pdf: reports pages', async () => {
    const texts = [
      { x: 40, y: 100, text: 'Date' },
      { x: 100, y: 100, text: 'Amount' },
      { x: 40, y: 120, text: '2026-02-01' },
      { x: 100, y: 120, text: '5.00' },
    ]
    const d = projectWith(
      { 'a.pdf': buildPdf([{ texts }, { texts: [{ x: 40, y: 100, text: 'Notes' }] }]) },
      `version: 1
pipeline: pdf-local
source:
  id: pdf-local
  type: pdf
  path: ./data/*.pdf
  options:
    header: { required: [Date, Amount] }
    columns:
      - { name: Date, from: 30, to: 95 }
      - { name: Amount, from: 95, to: 200 }
    rowAnchor: Date
`,
    )
    const json = await run(d, ['--json'])
    expect(json.code, json.stdout + json.stderr).toBe(0)
    expect((parse(json.stdout) as { pages: unknown }).pages).toEqual({ read: 2, withoutHeader: 1 })
    const text = await run(d)
    expect(text.stdout).toContain('pages 2 read / 1 without the header')
  })
  it('csv: a fieldMap the engine refuses is invalid input (exit 3)', async () => {
    const pipeline = `version: 1
pipeline: map-local
source:
  id: map-local
  type: csv
  path: ./data/*.csv
  fields: { Amount: { type: decimal, scale: 2 } }
`
    const d = projectWith({ 'a.csv': 'Date,Amount\n2026-02-01,5\n' }, pipeline)
    writeFileSync(
      join(d, 'p.yml'),
      `${pipeline}  fieldMap: { day: Date, total: { negate: Amount } }\n`,
    )
    const ok = await run(d, ['--json'])
    expect(ok.code, ok.stdout + ok.stderr).toBe(0)
    // Schema-valid, but the pattern does not compile: the engine refuses it before reading.
    writeFileSync(
      join(d, 'p.yml'),
      `${pipeline}  fieldMap: { day: Date, total: { capture: Amount, pattern: "(" } }\n`,
    )
    const bad = await run(d, ['--json'])
    expect(bad.code, bad.stdout + bad.stderr).toBe(3)
    expect(bad.stdout).toContain('fieldMap.total.pattern')
  })
})
