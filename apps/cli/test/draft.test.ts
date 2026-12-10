import { expectGolden } from '@portara-io/testkit'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { fixtures, portara } from './helpers.js'

const tmp = (): string => mkdtempSync(join(tmpdir(), 'portara-draft-'))
const parse = (s: string): Record<string, unknown> => JSON.parse(s) as Record<string, unknown>
interface Report {
  ok: boolean
  status: string
  questions: {
    property: string
    kind: string
    options?: { value: unknown; interface?: string; domain?: string }[]
    default?: unknown
    confidence?: number
  }[]
  pipeline: Record<string, unknown>
  yaml?: string
  trial?: { rows: number; rejected: number; distinctKeys: number; rejects: unknown[] }
  validation: { ok: boolean; errors?: { path: string }[] }
  errors?: { message: string }[]
  notes?: string[]
}

const CSV =
  'Id;Date;Amount;Memo\n1;03/04/2026;12,50;ZQX-SENTINEL\n2;04/04/2026;3,00;coffee\n3;05/04/2026;-7,25;refund\n'

let port = 0
const server = createServer((req, res) => {
  const page = Number(new URL(req.url ?? '/', 'http://x').searchParams.get('page') ?? '1')
  res.setHeader('content-type', 'application/json')
  res.end(
    JSON.stringify({
      data:
        page === 1
          ? [
              { id: 1, updated_at: '2026-01-01', name: 'ZQX-SENTINEL' },
              { id: 2, updated_at: '2026-01-02', name: 'b' },
            ]
          : [],
    }),
  )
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

describe('portara draft from a sample CSV', () => {
  it('first call: needs-answers with identity, the ambiguous date and the key; never a value', async () => {
    const d = tmp()
    writeFileSync(join(d, 'jan.csv'), CSV)
    const r = await portara(['draft', 'jan.csv', '--type', 'csv', '--json'], {}, d)
    expect(r.code, r.stdout + r.stderr).toBe(0)
    const rep = parse(r.stdout) as unknown as Report
    expect(rep.status).toBe('needs-answers')
    const props = rep.questions.map((q) => q.property)
    expect(props).toEqual(
      expect.arrayContaining([
        '/pipeline',
        '/source/id',
        '/source/path',
        '/source/fields/Date/pattern',
      ]),
    )
    expect(rep.pipeline['source']).toMatchObject({ type: 'csv', options: { delimiter: ';' } })
    expect(r.stdout).not.toContain('ZQX-SENTINEL')
    expect(r.stdout).not.toContain('12,50')
  })
  it('with answers: complete, validated, tried, written; the YAML runs on extract unchanged', async () => {
    const d = tmp()
    writeFileSync(join(d, 'jan.csv'), CSV)
    writeFileSync(
      join(d, 'a.json'),
      JSON.stringify({
        '/source/type': 'csv',
        '/pipeline': 'jan',
        '/source/id': 'jan',
        '/source/path': './jan.csv',
        '/source/fields/Date/pattern': 'dd/MM/yyyy',
        '/source/fields/Amount': { type: 'decimal', decimalSeparator: ',' },
        '/key/fields': ['Id'],
        '/source/options/headerRow': 1,
      }),
    )
    const r = await portara(
      ['draft', 'jan.csv', '--answers', 'a.json', '--out', 'p.yml', '--json'],
      {},
      d,
    )
    expect(r.code, r.stdout + r.stderr).toBe(0)
    const rep = parse(r.stdout) as unknown as Report
    expect(rep.status).toBe('complete')
    expect(rep.validation.ok).toBe(true)
    expect(rep.trial).toMatchObject({ rows: 3, rejected: 0, distinctKeys: 3 })
    expect(r.stdout).not.toContain('ZQX-SENTINEL')
    const yaml = readFileSync(join(d, 'p.yml'), 'utf8')
    expect(yaml).toContain('type: csv')
    expect(yaml).not.toContain('headerRow') // schema default, not written
    await expectGolden(rep.pipeline, join(import.meta.dirname, 'golden', 'draft-csv.json'))
    const v = await portara(['validate', 'p.yml', '--json'], {}, d)
    expect(v.code).toBe(0)
    const x = await portara(['extract', 'p.yml', '--out', 'o.ndjson', '--json'], {}, d)
    expect(x.code, x.stdout + x.stderr).toBe(0)
    expect((parse(x.stdout) as { streams: { rows: number }[] }).streams[0]?.rows).toBe(3)
  })
  it('an answer at an unknown pointer is re-asked as a validation error, not written', async () => {
    const d = tmp()
    writeFileSync(join(d, 'jan.csv'), CSV)
    writeFileSync(
      join(d, 'a.json'),
      JSON.stringify({
        '/source/type': 'csv',
        '/pipeline': 'jan',
        '/source/id': 'jan',
        '/source/path': './jan.csv',
        '/source/fields/Date/pattern': 'dd/MM/yyyy',
        '/source/fields/Amount': { type: 'decimal', decimalSeparator: ',' },
        '/key/fields': ['Id'],
        '/source/options/headerRow': 1,
        '/source/optoins/delimiter': ';',
      }),
    )
    const r = await portara(['draft', 'jan.csv', '--answers', 'a.json', '--json'], {}, d)
    expect(r.code).toBe(0)
    const rep = parse(r.stdout) as unknown as Report
    expect(rep.status).toBe('needs-answers')
    expect(rep.questions.map((q) => q.property)).toContain('/source/optoins')
  })
  it('a wrong date pattern: the trial rejects, reopens the column once, and the draft is still written', async () => {
    const d = tmp()
    writeFileSync(join(d, 'jan.csv'), CSV)
    writeFileSync(
      join(d, 'a.json'),
      JSON.stringify({
        '/source/type': 'csv',
        '/pipeline': 'jan',
        '/source/id': 'jan',
        '/source/path': './jan.csv',
        '/source/fields/Date/pattern': 'yyyy-MM-dd',
        '/source/fields/Amount': { type: 'decimal', decimalSeparator: ',' },
        '/key/fields': ['Id'],
        '/source/options/headerRow': 1,
      }),
    )
    const r = await portara(
      ['draft', 'jan.csv', '--answers', 'a.json', '--out', 'p.yml', '--json'],
      {},
      d,
    )
    expect(r.code).toBe(0)
    const rep = parse(r.stdout) as unknown as Report
    expect(rep.trial).toMatchObject({ rows: 0, rejected: 3 })
    expect(rep.trial?.rejects[0]).toMatchObject({ row: 2, column: 'Date' })
    expect(JSON.stringify(rep.trial)).not.toContain('03/04/2026')
    // The column's question was answered already, so it is reported, not re-asked; the draft is complete.
    expect(rep.status).toBe('complete')
    expect(readFileSync(join(d, 'p.yml'), 'utf8')).toContain('yyyy-MM-dd')
  })
  it('--type csv with a fieldMap: an output named at /- is asked as a map question; only mapped outputs are kept', async () => {
    const d = tmp()
    writeFileSync(join(d, 'jan.csv'), CSV)
    const answers = {
      '/pipeline': 'jan',
      '/source/id': 'jan',
      '/source/path': './jan.csv',
      '/source/fields/Date/pattern': 'dd/MM/yyyy',
      '/source/fields/Amount': { type: 'decimal', decimalSeparator: ',' },
      '/source/options/headerRow': 1,
      '/key/fields': ['ref'],
    }
    writeFileSync(join(d, 'a.json'), JSON.stringify({ ...answers, '/source/fieldMap/-': 'total' }))
    const first = parse(
      (await portara(['draft', 'jan.csv', '--type', 'csv', '--answers', 'a.json', '--json'], {}, d))
        .stdout,
    ) as unknown as Report
    expect(first.questions.find((q) => q.property === '/source/fieldMap/total')).toMatchObject({
      kind: 'map',
      options: [{ value: 'Id' }, { value: 'Date' }, { value: 'Amount' }, { value: 'Memo' }],
    })
    writeFileSync(
      join(d, 'a.json'),
      JSON.stringify({
        ...answers,
        '/source/fieldMap/ref': 'Id',
        '/source/fieldMap/day': 'Date',
        '/source/fieldMap/total': { negate: 'Amount' },
        '/source/fieldMap/-': '',
      }),
    )
    const r = await portara(
      ['draft', 'jan.csv', '--type', 'csv', '--answers', 'a.json', '--out', 'p.yml', '--json'],
      {},
      d,
    )
    const rep = parse(r.stdout) as unknown as Report
    expect(rep.status, r.stdout).toBe('complete')
    expect((rep.pipeline['source'] as { fieldMap: Record<string, unknown> }).fieldMap).toEqual({
      ref: 'Id',
      day: 'Date',
      total: { negate: 'Amount' },
    })
    expect(rep.trial).toMatchObject({ rows: 3, distinctKeys: 3 })
    await expectGolden(
      rep.pipeline,
      join(import.meta.dirname, 'golden', 'draft-csv-field-map.json'),
    )
    const x = await portara(['extract', 'p.yml', '--out', 'o.ndjson', '--json'], {}, d)
    expect(x.code, x.stdout + x.stderr).toBe(0)
  })
  it('a profile plugin: no date mapped asks which one; no currency is asked at /source/account/currency', async () => {
    // `ledger-file` (a manifest-only test plugin): a fieldMap with a required
    // output and an anyOf, and an if/else on the currency. The re-ask comes
    // from the CLI's own validation issues, not hand-written ones.
    const d = tmp()
    writeFileSync(join(d, 'jan.csv'), CSV)
    cpSync(join(fixtures, 'plugins', 'ledger-file'), join(d, 'ledger-file'), { recursive: true })
    const answers = {
      '/pipeline': 'ledger',
      '/source/id': 'ledger',
      '/source/path': './jan.csv',
      '/source/fields/Date/pattern': 'dd/MM/yyyy',
      '/source/fields/Amount': { type: 'decimal', decimalSeparator: ',' },
      '/source/options/headerRow': 1,
      '/source/account/id': 'acc',
      '/source/fieldMap/amount': 'Amount',
    }
    const args = [
      'draft',
      'jan.csv',
      '--type',
      'ledger-file',
      '--plugin',
      './ledger-file',
      '--answers',
      'a.json',
      '--json',
    ]
    writeFileSync(join(d, 'a.json'), JSON.stringify(answers))
    const first = await portara(args, {}, d)
    expect(first.code, first.stdout + first.stderr).toBe(0)
    const open = parse(first.stdout) as unknown as Report
    expect(open.questions.find((q) => q.property === '/source/fieldMap/-')).toMatchObject({
      kind: 'choice',
      options: [{ value: 'bookingDate' }, { value: 'valueDate' }, { value: 'transactionDate' }],
    })
    writeFileSync(
      join(d, 'a.json'),
      JSON.stringify({
        ...answers,
        '/source/fieldMap/transactionDate': 'Date',
        '/source/fieldMap/-': '',
      }),
    )
    const r = await portara(args, {}, d)
    expect(r.code, r.stdout + r.stderr).toBe(0)
    const rep = parse(r.stdout) as unknown as Report
    expect(rep.status, r.stdout).toBe('needs-answers')
    expect(rep.questions.map((q) => q.property)).toEqual(['/source/account/currency'])
    expect(rep.yaml).toBeUndefined()
  })
  it('--type csv with a fieldMap: a reject on an output reopens its expression, with no yaml; answering it back insists', async () => {
    const d = tmp()
    writeFileSync(
      join(d, 'jan.csv'),
      'Date,Desc,Amount\n2026-01-03,coffee,12.50\n2026-01-04,tea,n/a\n2026-01-05,cake,3.10\n',
    )
    const answers = {
      '/pipeline': 'jan',
      '/source/id': 'jan',
      '/source/path': './jan.csv',
      '/source/options/headerRow': 1,
      '/key/fields': ['day'],
      '/source/fieldMap': { day: 'Date', total: { negate: 'Amount' } },
      '/source/fieldMap/-': '',
    }
    writeFileSync(join(d, 'a.json'), JSON.stringify(answers))
    const args = ['draft', 'jan.csv', '--type', 'csv', '--answers', 'a.json', '--out', 'p.yml']
    const r = await portara([...args, '--json'], {}, d)
    expect(r.code, r.stdout + r.stderr).toBe(0)
    const rep = parse(r.stdout) as unknown as Report & { out?: string }
    expect(rep.status, r.stdout).toBe('needs-answers')
    expect(rep.trial).toMatchObject({ rejected: 1 })
    expect(rep.questions).toEqual([
      expect.objectContaining({
        property: '/source/fieldMap/total',
        kind: 'map',
        default: { negate: 'Amount' },
        required: false,
      }),
    ])
    expect(rep.yaml).toBeUndefined()
    expect(rep.out).toBeUndefined()
    expect(existsSync(join(d, 'p.yml'))).toBe(false)
    expect(r.stdout).not.toContain('n/a')
    writeFileSync(
      join(d, 'a.json'),
      JSON.stringify({ ...answers, '/source/fieldMap/total': { negate: 'Amount' } }),
    )
    const again = parse((await portara([...args, '--json'], {}, d)).stdout) as unknown as Report
    expect(again.status).toBe('complete')
    expect(again.yaml).toContain('negate: Amount')
  })
  it('--type csv with a fieldMap: an engine ConfigError in the trial is a question at /source, answers kept', async () => {
    const d = tmp()
    writeFileSync(join(d, 'jan.csv'), CSV)
    writeFileSync(
      join(d, 'a.json'),
      JSON.stringify({
        '/pipeline': 'jan',
        '/source/id': 'jan',
        '/source/path': './jan.csv',
        '/source/fields/Date/pattern': 'dd/MM/yyyy',
        '/source/fields/Amount': { type: 'decimal', decimalSeparator: ',' },
        '/source/options/headerRow': 1,
        '/key/fields': ['day'],
        // Schema-valid, but the pattern does not compile: the engine refuses it.
        '/source/fieldMap': { day: 'Date', tag: { capture: 'Memo', pattern: '(' } },
        '/source/fieldMap/-': '',
      }),
    )
    const r = await portara(
      ['draft', 'jan.csv', '--type', 'csv', '--answers', 'a.json', '--json'],
      {},
      d,
    )
    expect(r.code, r.stdout + r.stderr).toBe(0)
    const rep = parse(r.stdout) as unknown as Report
    expect(rep.ok).toBe(true)
    expect(rep.status).toBe('needs-answers')
    expect(rep.questions).toEqual([
      expect.objectContaining({
        property: '/source',
        message: expect.stringContaining('fieldMap.tag.pattern'),
      }),
    ])
    expect(rep.validation.errors?.[0]).toMatchObject({ path: '/source' })
    expect((rep.pipeline['source'] as { fieldMap: unknown }).fieldMap).toMatchObject({
      day: 'Date',
      tag: { capture: 'Memo', pattern: '(' },
    })
    expect(rep.yaml).toBeUndefined()
  })
})

describe('portara draft trial', () => {
  const answers = (extra: Record<string, unknown> = {}): string =>
    JSON.stringify({
      '/source/type': 'csv',
      '/pipeline': 'jan',
      '/source/id': 'jan',
      '/source/path': './jan.csv',
      '/source/fields/Amount': { type: 'decimal', decimalSeparator: ',' },
      '/key/fields': ['Id'],
      '/source/options/headerRow': 1,
      ...extra,
    })
  it('stops at --sample-rows counting rejects: every row rejected in a longer file is still a complete draft', async () => {
    const d = tmp()
    const rows = Array.from(
      { length: 12 },
      (_, i) => `${i + 1};${String(i + 1).padStart(2, '0')}/04/2026;1,00;m${i}`,
    )
    writeFileSync(join(d, 'jan.csv'), `Id;Date;Amount;Memo\n${rows.join('\n')}\n`)
    writeFileSync(join(d, 'a.json'), answers({ '/source/fields/Date/pattern': 'yyyy-MM-dd' }))
    const r = await portara(
      ['draft', 'jan.csv', '--answers', 'a.json', '--sample-rows', '5', '--out', 'p.yml', '--json'],
      {},
      d,
    )
    expect(r.code, r.stdout + r.stderr).toBe(0)
    const rep = parse(r.stdout) as unknown as Report
    expect(rep.status).toBe('complete')
    expect(rep.trial?.rows).toBe(0)
    expect(rep.trial?.rejected).toBeGreaterThanOrEqual(5)
    expect(readFileSync(join(d, 'p.yml'), 'utf8')).toContain('yyyy-MM-dd')
  })
  it('a key that repeats in the sample is noted, not an error', async () => {
    const d = tmp()
    writeFileSync(
      join(d, 'jan.csv'),
      'Id;Date;Amount;Memo\n1;03/04/2026;12,50;a\n1;03/04/2026;12,50;a\n2;04/04/2026;3,00;b\n',
    )
    writeFileSync(join(d, 'a.json'), answers({ '/source/fields/Date/pattern': 'dd/MM/yyyy' }))
    const r = await portara(['draft', 'jan.csv', '--answers', 'a.json', '--json'], {}, d)
    expect(r.code, r.stdout + r.stderr).toBe(0)
    const rep = parse(r.stdout) as unknown as Report
    expect(rep.status, r.stdout).toBe('complete')
    expect(rep.trial).toMatchObject({ rows: 3, distinctKeys: 2 })
    expect(rep.notes?.[0]).toContain('not unique')
  })
  it('a malformed NDJSON line is rejected with a reason that carries no input text', async () => {
    const d = tmp()
    const good = [1, 2, 3, 4].map((i) => JSON.stringify({ id: i, memo: `m${i}` }))
    writeFileSync(join(d, 's.ndjson'), `${good.join('\n')}\n{"id":5,"memo":ZQX-SENTINEL}\n`)
    writeFileSync(
      join(d, 'a.json'),
      JSON.stringify({
        '/pipeline': 's',
        '/source/id': 's',
        '/source/path': './s.ndjson',
        '/key/fields': ['id'],
      }),
    )
    const r = await portara(
      ['draft', 's.ndjson', '--type', 'json', '--answers', 'a.json', '--json'],
      {},
      d,
    )
    expect(r.code, r.stdout + r.stderr).toBe(0)
    const rep = parse(r.stdout) as unknown as Report
    expect(rep.status, r.stdout).toBe('complete')
    expect(rep.trial).toMatchObject({ rows: 4, rejected: 1 })
    expect(r.stdout).not.toContain('ZQX')
  })
})

describe('portara draft --type rest', () => {
  it('pre-fills from a sample response, asks baseUrl, auth and pagination, and the YAML extracts against the local server', async () => {
    const d = tmp()
    // Only `id` is distinct across the sampled records, so it is the one key pre-filled.
    writeFileSync(
      join(d, 'resp.json'),
      JSON.stringify({
        data: [
          { id: 1, updated_at: '2026-01-01', name: 'ZQX-SENTINEL' },
          { id: 2, updated_at: '2026-01-01', name: 'ZQX-SENTINEL' },
        ],
      }),
    )
    const first = await portara(
      ['draft', '--type', 'rest', '--sample-response', 'resp.json', '--json'],
      {},
      d,
    )
    expect(first.code, first.stdout + first.stderr).toBe(0)
    const rep1 = parse(first.stdout) as unknown as Report
    expect(rep1.pipeline['source']).toMatchObject({
      type: 'rest',
      streams: [{ records: '$.data[*]', keyFields: ['id'] }],
    })
    expect(rep1.questions.map((q) => q.property)).toEqual(
      expect.arrayContaining([
        '/source/baseUrl',
        '/source/auth/strategy',
        '/source/pagination/strategy',
        '/source/streams/0/name',
        '/source/streams/0/request/path',
        '/incremental/cursorField',
      ]),
    )
    expect(first.stdout).not.toContain('ZQX-SENTINEL')
    writeFileSync(
      join(d, 'a.json'),
      JSON.stringify({
        '/pipeline': 'api',
        '/source/id': 'api',
        '/source/baseUrl': `http://127.0.0.1:${port}`,
        '/source/auth/strategy': 'none',
        '/source/pagination/strategy': 'page',
        '/source/pagination/size': 2,
        '/source/streams/0/name': 'items',
        '/source/streams/0/request/path': '/items',
        '/source/streams/1': false,
        '/source/streams/0/keyFields': ['id'],
        '/incremental/cursorField': 'updated_at',
      }),
    )
    const r = await portara(
      [
        'draft',
        '--type',
        'rest',
        '--sample-response',
        'resp.json',
        '--answers',
        'a.json',
        '--out',
        'p.yml',
        '--json',
      ],
      {},
      d,
    )
    const rep = parse(r.stdout) as unknown as Report
    expect(rep.status, r.stdout).toBe('complete')
    expect(rep.trial).toBeUndefined() // no --trial on an API source
    await expectGolden(
      {
        ...rep.pipeline,
        source: { ...(rep.pipeline['source'] as object), baseUrl: 'http://127.0.0.1:PORT' },
      },
      join(import.meta.dirname, 'golden', 'draft-rest.json'),
    )
    const x = await portara(
      ['extract', 'p.yml', '--out', 'o.ndjson', '--work-dir', '.portara', '--json'],
      {},
      d,
    )
    expect(x.code, x.stdout + x.stderr).toBe(0)
    expect((parse(x.stdout) as { streams: { rows: number }[] }).streams[0]?.rows).toBe(2)
  })
  it('the cursor question is declinable: null completes the draft without incremental', async () => {
    const d = tmp()
    writeFileSync(
      join(d, 'resp.json'),
      JSON.stringify({
        data: [
          { id: 1, updated_at: '2026-01-01' },
          { id: 2, updated_at: '2026-01-02' },
        ],
      }),
    )
    writeFileSync(
      join(d, 'a.json'),
      JSON.stringify({
        '/pipeline': 'api',
        '/source/id': 'api',
        '/source/baseUrl': 'https://x.invalid',
        '/source/auth/strategy': 'none',
        '/source/pagination/strategy': 'none',
        '/source/streams/0/name': 'items',
        '/source/streams/0/request/path': '/items',
        '/source/streams/1': false,
        '/source/streams/0/keyFields': ['id'],
        '/incremental/cursorField': null,
      }),
    )
    const r = await portara(
      [
        'draft',
        '--type',
        'rest',
        '--sample-response',
        'resp.json',
        '--answers',
        'a.json',
        '--json',
      ],
      {},
      d,
    )
    expect(r.code, r.stdout + r.stderr).toBe(0)
    const rep = parse(r.stdout) as unknown as Report
    expect(rep.status, r.stdout).toBe('complete')
    expect(rep.pipeline['incremental']).toBeUndefined()
    expect(rep.yaml).not.toContain('incremental')
  })
  it('a secret answer is written as ${env.NAME} and validates without the variable set', async () => {
    const d = tmp()
    writeFileSync(
      join(d, 'a.json'),
      JSON.stringify({
        '/pipeline': 'api',
        '/source/id': 'api',
        '/source/baseUrl': 'http://127.0.0.1:9',
        '/source/auth/strategy': 'bearer',
        '/source/auth/token': '${env.API_TOKEN}',
        '/source/pagination/strategy': 'none',
        '/source/streams/0/name': 's',
        '/source/streams/0/request/path': '/s',
        '/source/streams/1': false,
      }),
    )
    const r = await portara(['draft', '--type', 'rest', '--answers', 'a.json', '--json'], {}, d)
    const rep = parse(r.stdout) as unknown as Report
    expect(rep.status, r.stdout).toBe('complete')
    expect(rep.yaml).toContain('token: ${env.API_TOKEN}')
  })
  it('a pasted token is never written or echoed: the question is asked again', async () => {
    const d = tmp()
    writeFileSync(
      join(d, 'a.json'),
      JSON.stringify({
        '/pipeline': 'api',
        '/source/id': 'api',
        '/source/baseUrl': 'http://127.0.0.1:9',
        '/source/auth/strategy': 'bearer',
        '/source/auth/token': 'sk-live-ZQX-SENTINEL.abc',
        '/source/pagination/strategy': 'none',
        '/source/streams/0/name': 's',
        '/source/streams/0/request/path': '/s',
        '/source/streams/1': false,
      }),
    )
    const r = await portara(
      ['draft', '--type', 'rest', '--answers', 'a.json', '--out', 'p.yml', '--json'],
      {},
      d,
    )
    expect(r.code, r.stdout + r.stderr).toBe(0)
    const rep = parse(r.stdout) as unknown as Report
    expect(rep.status).toBe('needs-answers')
    expect(rep.questions.find((q) => q.property === '/source/auth/token')).toMatchObject({
      kind: 'secret',
    })
    expect(rep.yaml).toBeUndefined()
    expect(r.stdout + r.stderr).not.toContain('ZQX-SENTINEL')
    expect(existsSync(join(d, 'p.yml'))).toBe(false)
    const text = await portara(['draft', '--type', 'rest', '--answers', 'a.json'], {}, d)
    expect(text.stdout + text.stderr).not.toContain('ZQX-SENTINEL')
  })
  it('a secret inside an object answer at a parent pointer is never written or echoed', async () => {
    const d = tmp()
    writeFileSync(
      join(d, 'a.json'),
      JSON.stringify({
        '/pipeline': 'api',
        '/source/id': 'api',
        '/source/baseUrl': 'http://127.0.0.1:9',
        '/source/auth': { strategy: 'bearer', token: 'sk-live-ZQX-SENTINEL' },
        '/source/pagination/strategy': 'none',
        '/source/streams/0/name': 's',
        '/source/streams/0/request/path': '/s',
        '/source/streams/1': false,
      }),
    )
    const r = await portara(
      ['draft', '--type', 'rest', '--answers', 'a.json', '--out', 'p.yml', '--json'],
      {},
      d,
    )
    expect(r.code, r.stdout + r.stderr).toBe(0)
    const rep = parse(r.stdout) as unknown as Report
    expect(rep.status).toBe('needs-answers')
    const q = rep.questions.find((x) => x.property === '/source/auth/token')
    expect(q).toMatchObject({ kind: 'secret' })
    expect(q?.default).toBeUndefined()
    expect(rep.yaml).toBeUndefined()
    expect(r.stdout + r.stderr).not.toContain('ZQX-SENTINEL')
    expect(existsSync(join(d, 'p.yml'))).toBe(false)
  })
})

describe('portara draft --trial on an API source', () => {
  const seen: (string | undefined)[] = []
  let apiPort = 0
  const api = createServer((req, res) => {
    seen.push(req.headers.authorization)
    if (req.url?.startsWith('/broken') === true) {
      res.statusCode = 400
      res.end('{}')
      return
    }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify([{ id: 1 }, { id: 2 }]))
  })
  beforeAll(async () => {
    await new Promise<void>((r) =>
      api.listen(0, '127.0.0.1', () => {
        apiPort = (api.address() as { port: number }).port
        r()
      }),
    )
  })
  afterAll(() => api.close())
  const answers = (path: string): string =>
    JSON.stringify({
      '/pipeline': 'api',
      '/source/id': 'api',
      '/source/baseUrl': `http://127.0.0.1:${apiPort}`,
      '/source/auth/strategy': 'bearer',
      '/source/auth/token': '${env.API_TOKEN}',
      '/source/pagination/strategy': 'none',
      '/source/streams/0/name': 'items',
      '/source/streams/0/request/path': path,
      '/source/streams/0/keyFields': ['id'],
      '/source/streams/1': false,
    })

  it('calls the API with the real credential from the environment', async () => {
    const d = tmp()
    writeFileSync(join(d, 'a.json'), answers('/items'))
    seen.length = 0
    const r = await portara(
      ['draft', '--type', 'rest', '--answers', 'a.json', '--trial', '--json'],
      { API_TOKEN: 'realtoken' },
      d,
    )
    expect(r.code, r.stdout + r.stderr).toBe(0)
    const rep = parse(r.stdout) as unknown as Report
    expect(rep.status, r.stdout).toBe('complete')
    expect(rep.trial).toMatchObject({ rows: 2, distinctKeys: 2 })
    expect(seen).toContain('Bearer realtoken')
    expect(seen).not.toContain('Bearer <API_TOKEN>')
    expect(r.stdout).not.toContain('realtoken')
  })
  it('an unset credential variable exits 3 with the env error, before any call', async () => {
    const d = tmp()
    writeFileSync(join(d, 'a.json'), answers('/items'))
    seen.length = 0
    const r = await portara(
      ['draft', '--type', 'rest', '--answers', 'a.json', '--trial', '--json'],
      {},
      d,
    )
    expect(r.code, r.stdout + r.stderr).toBe(3)
    const rep = parse(r.stdout) as unknown as Report & {
      errors: { keyword: string; message: string }[]
    }
    expect(rep.ok).toBe(false)
    expect(rep.errors[0]).toMatchObject({ keyword: 'env' })
    expect(rep.errors[0]?.message).toContain('API_TOKEN')
    expect(rep.yaml).toBeUndefined()
    expect(seen).toEqual([])
  })
  it('an engine error during the trial exits 1', async () => {
    const d = tmp()
    writeFileSync(join(d, 'a.json'), answers('/broken'))
    const r = await portara(
      ['draft', '--type', 'rest', '--answers', 'a.json', '--trial', '--json'],
      { API_TOKEN: 'realtoken' },
      d,
    )
    expect(r.code, r.stdout + r.stderr).toBe(1)
    expect((parse(r.stdout) as unknown as Report).ok).toBe(false)
  })
  it('a missing session exits 4 with the portara auth instructions', async () => {
    const d = tmp()
    writeFileSync(
      join(d, 'a.json'),
      JSON.stringify({
        '/pipeline': 'fx',
        '/source/id': 'fx-auth',
        '/source/streams': [{ name: 'customers', keyFields: ['id'], rows: [{ id: 1 }] }],
        '/source/streams/0/rows/1': false,
      }),
    )
    const r = await portara(
      [
        'draft',
        '--type',
        'fixture-auth',
        '--plugin',
        '@portara-io/plugin-fixture',
        '--answers',
        join(d, 'a.json'),
        '--trial',
        '--work-dir',
        join(d, '.portara'),
        '--json',
      ],
      {},
      // apps/cli, whose node_modules links `@portara-io/plugin-fixture`.
      join(import.meta.dirname, '..'),
    )
    expect(r.code, r.stdout + r.stderr).toBe(4)
    const rep = parse(r.stdout) as { ok: boolean; instructions?: string }
    expect(rep.ok).toBe(false)
    expect(rep.instructions).toMatch(/portara auth/)
  })
})

describe('portara draft usage', () => {
  it('a sample settles the interface, not the engine: /source/type is asked, the detected format is the default', async () => {
    const d = tmp()
    writeFileSync(join(d, 'jan.csv'), CSV)
    const r = await portara(['draft', 'jan.csv', '--json'], {}, d)
    expect(r.code, r.stdout + r.stderr).toBe(0)
    const rep = parse(r.stdout) as unknown as Report
    expect(rep.status).toBe('needs-answers')
    expect(rep.questions).toHaveLength(1)
    expect(rep.questions[0]).toMatchObject({
      property: '/source/type',
      default: 'csv',
      confidence: 0.9,
    })
    const values = rep.questions[0]?.options?.map((o) => o.value)
    expect(values).toEqual(expect.arrayContaining(['csv', 'xlsx', 'json', 'flr', 'xml', 'pdf']))
    expect(values).not.toContain('rest')
    expect(r.stdout).not.toContain('ZQX-SENTINEL')
    writeFileSync(join(d, 'a.json'), JSON.stringify({ '/source/type': 'csv' }))
    const next = parse(
      (await portara(['draft', 'jan.csv', '--answers', 'a.json', '--json'], {}, d)).stdout,
    ) as unknown as Report
    expect(next.pipeline['source']).toMatchObject({ type: 'csv' })
    expect(next.questions.map((q) => q.property)).toEqual(
      expect.arrayContaining([
        '/pipeline',
        '/source/id',
        '/source/path',
        '/source/fields/Date/pattern',
      ]),
    )
  })
  it('no sample, no --type: the engine question carries each manifest interface on every option', async () => {
    const r = await portara(['draft', '--json'], {}, tmp())
    expect(r.code).toBe(0)
    const rep = parse(r.stdout) as unknown as Report
    expect(rep.questions).toHaveLength(1)
    expect(rep.questions[0]?.property).toBe('/source/type')
    const options = rep.questions[0]?.options ?? []
    expect(options.map((o) => o.value)).toEqual(expect.arrayContaining(['csv', 'xlsx', 'rest']))
    for (const o of options) expect(o.interface, String(o.value)).toMatch(/^(file|api|database)$/)
    expect(options.find((o) => o.value === 'csv')).toMatchObject({ interface: 'file' })
    expect(options.find((o) => o.value === 'rest')).toMatchObject({ interface: 'api' })
  })
  it('no sample, no --type, --plugin: a plugin engine option carries its manifest domain', async () => {
    const d = tmp()
    cpSync(join(fixtures, 'plugins', 'ledger-file'), join(d, 'ledger-file'), { recursive: true })
    const r = await portara(['draft', '--plugin', './ledger-file', '--json'], {}, d)
    expect(r.code, r.stdout + r.stderr).toBe(0)
    const rep = parse(r.stdout) as unknown as Report
    expect(rep.questions[0]?.property).toBe('/source/type')
    expect(rep.questions[0]?.options?.find((o) => o.value === 'ledger-file')).toMatchObject({
      interface: 'file',
      domain: 'ledger',
    })
  })
  it('an unreadable sample or answers file exits 2; an unknown --type exits 3', async () => {
    const d = tmp()
    expect((await portara(['draft', 'nope.csv', '--json'], {}, d)).code).toBe(2)
    writeFileSync(join(d, 'a.csv'), 'id\n1\n')
    expect(
      (await portara(['draft', 'a.csv', '--answers', 'nope.json', '--json'], {}, d)).code,
    ).toBe(2)
    expect((await portara(['draft', 'a.csv', '--type', 'ftp', '--json'], {}, d)).code).toBe(3)
  })
  it('an answers file that is not a JSON object exits 2 and is never quoted', async () => {
    const d = tmp()
    writeFileSync(join(d, 'a.csv'), 'id\n1\n')
    for (const body of [
      '[1,2]',
      '"ZQX"',
      'null',
      '12',
      '{"/source/auth/token": sk-ZQX-SENTINEL}',
    ]) {
      writeFileSync(join(d, 'a.json'), body)
      const r = await portara(['draft', 'a.csv', '--answers', 'a.json', '--json'], {}, d)
      expect(r.code, body).toBe(2)
      expect(r.stdout + r.stderr).not.toContain('ZQX')
    }
  })
  it('a bad --sample-rows exits 2 before anything runs', async () => {
    const d = tmp()
    writeFileSync(join(d, 'jan.csv'), 'id\n1\n')
    const r = await portara(
      ['draft', 'jan.csv', '--type', 'csv', '--sample-rows', 'abc', '--json'],
      {},
      d,
    )
    expect(r.code, r.stdout + r.stderr).toBe(2)
    expect(r.stdout).toContain('--sample-rows: expected a positive integer')
  })
  it('an unreadable sample response or an unwritable --out exits 2', async () => {
    const d = tmp()
    expect(
      (
        await portara(
          ['draft', '--type', 'rest', '--sample-response', 'nope.json', '--json'],
          {},
          d,
        )
      ).code,
    ).toBe(2)
    writeFileSync(join(d, 'a.csv'), 'id\n1\n')
    writeFileSync(
      join(d, 'a.json'),
      JSON.stringify({
        '/source/type': 'csv',
        '/pipeline': 'a',
        '/source/id': 'a',
        '/source/path': './a.csv',
        '/source/options/delimiter': ',',
        '/key/fields': ['id'],
        '/source/options/headerRow': 1,
      }),
    )
    const r = await portara(['draft', 'a.csv', '--answers', 'a.json', '--out', d, '--json'], {}, d)
    expect(r.code, r.stdout).toBe(2)
    expect((parse(r.stdout) as unknown as Report).errors?.[0]?.message).toContain('cannot write')
  })
})

describe('portara draft with plugins', () => {
  /** apps/cli, whose node_modules links `@portara-io/plugin-fixture`. */
  const cliDir = join(import.meta.dirname, '..')
  const fixtureAnswers = (d: string): string => {
    const file = join(d, 'a.json')
    writeFileSync(
      file,
      JSON.stringify({
        '/pipeline': 'fx',
        '/source/id': 'fx',
        '/source/streams': [{ name: 'customers', keyFields: ['id'], rows: [{ id: 1 }] }],
        '/source/streams/0/rows/1': false, // no further row
      }),
    )
    return file
  }

  it('draft --type fixture --plugin @portara-io/plugin-fixture writes plugins: into the pipeline', async () => {
    const d = tmp()
    const out = join(d, 'p.yml')
    const r = await portara(
      [
        'draft',
        '--type',
        'fixture',
        '--plugin',
        '@portara-io/plugin-fixture',
        '--answers',
        fixtureAnswers(d),
        '--out',
        out,
        '--json',
      ],
      {},
      cliDir,
    )
    expect(r.code, r.stdout + r.stderr).toBe(0)
    const rep = parse(r.stdout) as unknown as Report
    expect(rep.status).toBe('complete')
    expect(Object.keys(rep.pipeline)).toEqual(['version', 'pipeline', 'plugins', 'source'])
    expect(rep.pipeline['plugins']).toEqual(['@portara-io/plugin-fixture'])
    expect(readFileSync(out, 'utf8')).toMatch(/\nplugins:\n {2}- "?@portara-io\/plugin-fixture"?\n/)
    const v = await portara(['validate', out, '--json'], {}, cliDir)
    expect(v.code, v.stdout).toBe(0)
  })

  it('draft --all-plugins offers plugin engines in the engine question', async () => {
    const r = await portara(['draft', '--all-plugins', '--json'], {}, cliDir)
    expect(r.code, r.stdout + r.stderr).toBe(0)
    const rep = parse(r.stdout) as unknown as Report
    expect(rep.questions[0]?.options?.map((o) => o.value)).toEqual(
      expect.arrayContaining(['csv', 'fixture', 'fixture-auth']),
    )
  })

  it('draft --type csv writes no plugins: key', async () => {
    const d = tmp()
    writeFileSync(join(d, 'a.csv'), 'id\n1\n')
    const r = await portara(['draft', 'a.csv', '--type', 'csv', '--json'], {}, d)
    expect(r.code, r.stdout + r.stderr).toBe(0)
    const rep = parse(r.stdout) as unknown as Report
    expect(rep.pipeline['source']).toMatchObject({ type: 'csv' })
    expect(rep.pipeline).not.toHaveProperty('plugins')
  })

  it('draft --type of an unregistered engine hints at --plugin, exit 3', async () => {
    const r = await portara(['draft', '--type', 'fixture', '--json'], {}, cliDir)
    expect(r.code).toBe(3)
    const rep = parse(r.stdout) as unknown as Report
    expect(rep.errors?.[0]?.message).toMatch(
      /^no registered connector "fixture";.*If it comes from a package, pass --plugin <name>$/,
    )
  })

  it('draft --plugin nope exits 3 with a plugin issue at path ""', async () => {
    const r = await portara(['draft', '--plugin', 'nope', '--json'], {}, cliDir)
    expect(r.code).toBe(3)
    expect(parse(r.stdout)['errors']).toEqual([
      expect.objectContaining({ path: '', keyword: 'plugin' }),
    ])
  })
})

describe('portara draft writes the plugin spec it was given', () => {
  /**
   * A copy of the `main-only` fixture (export `name` "main-only", source
   * "main-only-src") at `dir`, with its package.json `name` set to `pkgName`,
   * so the spec the user gives and the export's name differ.
   */
  const installPlugin = (dir: string, pkgName: string): void => {
    cpSync(join(fixtures, 'plugins', 'main-only'), dir, { recursive: true })
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({
        name: pkgName,
        version: '1.0.0',
        private: true,
        type: 'module',
        main: './index.js',
        portara: { plugin: 1 },
      }),
    )
  }
  const answers = (d: string): string => {
    const file = join(d, 'a.json')
    writeFileSync(file, JSON.stringify({ '/pipeline': 'mo', '/source/id': 'mo' }))
    return file
  }
  const draftTo = async (
    d: string,
    out: string,
    flags: string[],
  ): Promise<{ plugins: unknown; status: unknown }> => {
    const r = await portara(
      [
        'draft',
        '--type',
        'main-only-src',
        ...flags,
        '--answers',
        answers(d),
        '--out',
        out,
        '--json',
      ],
      {},
      d,
    )
    expect(r.code, r.stdout + r.stderr).toBe(0)
    const rep = parse(r.stdout) as unknown as Report
    return { plugins: rep.pipeline['plugins'], status: rep.status }
  }
  const expectValid = async (file: string, cwd: string): Promise<void> => {
    const v = await portara(['validate', file, '--json'], {}, cwd)
    expect(v.code, v.stdout + v.stderr).toBe(0)
  }

  it('a package name is written as given, not as the export name', async () => {
    const d = tmp()
    installPlugin(join(d, 'node_modules', 'renamed-plug'), 'renamed-plug')
    const out = join(d, 'p.yml')
    expect(await draftTo(d, out, ['--plugin', 'renamed-plug'])).toEqual({
      plugins: ['renamed-plug'],
      status: 'complete',
    })
    await expectValid(out, d)
  })

  it('a ./ spec is rebased from cwd to the folder of --out', async () => {
    const d = tmp()
    installPlugin(join(d, 'myplug'), 'myplug')
    mkdirSync(join(d, 'recipes'))
    const out = join(d, 'recipes', 'p.yml')
    expect(await draftTo(d, out, ['--plugin', './myplug'])).toEqual({
      plugins: ['../myplug'],
      status: 'complete',
    })
    await expectValid(out, d)
    await expectValid(out, join(d, 'recipes'))
  })

  it('a ./ spec printed to stdout stays relative to cwd', async () => {
    const d = tmp()
    installPlugin(join(d, 'myplug'), 'myplug')
    const r = await portara(
      [
        'draft',
        '--type',
        'main-only-src',
        '--plugin',
        './myplug',
        '--answers',
        answers(d),
        '--json',
      ],
      {},
      d,
    )
    expect(r.code, r.stdout + r.stderr).toBe(0)
    expect((parse(r.stdout) as unknown as Report).pipeline['plugins']).toEqual(['./myplug'])
  })

  it('a plugin found by --all-plugins is written as its package.json name', async () => {
    const d = tmp()
    installPlugin(join(d, 'node_modules', 'scanned-plug'), 'scanned-plug')
    mkdirSync(join(d, 'out'))
    const out = join(d, 'out', 'p.yml')
    expect(await draftTo(d, out, ['--all-plugins'])).toEqual({
      plugins: ['scanned-plug'],
      status: 'complete',
    })
    await expectValid(out, d)
  })
})
