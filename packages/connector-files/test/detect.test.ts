import { buildXlsx } from '@portara-io/testkit'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { detectFileConfig } from '../src/detect/detect.js'

function dir(): string {
  return mkdtempSync(join(tmpdir(), 'portara-detect-'))
}

describe('detectFileConfig', () => {
  it('proposes a csv config: delimiter, header row, typed fields, a unique column as key', async () => {
    const d = dir()
    writeFileSync(
      join(d, 'c.csv'),
      'id;amount;when;note\n1;1.50;2025-01-05;x\n2;2.25;2025-01-06;\n3;3;2025-01-07;y\n',
    )
    const r = await detectFileConfig('c.csv', { deps: { cwd: () => d } })
    expect(r.type).toBe('csv')
    expect(r.config).toEqual({
      type: 'csv',
      path: 'c.csv',
      options: { delimiter: ';', headerRow: 1 },
      fields: {
        id: { type: 'integer' },
        amount: { type: 'decimal' },
        when: { type: 'date', pattern: 'yyyy-MM-dd' },
      },
      key: { fields: ['id'] },
    })
    expect(r.findings).toContainEqual({ property: '/options/delimiter', value: ';', confidence: 1 })
    expect(r.findings).toContainEqual({
      property: '/options/encoding',
      value: 'utf-8',
      confidence: 1,
    })
    expect(r.findings).toContainEqual({ property: '/key/fields', value: ['id'], confidence: 0.7 })
    expect(r.questions).toEqual([])
  })
  it('asks instead of guessing: ambiguous dates, decimal commas, no unique column', async () => {
    const d = dir()
    writeFileSync(join(d, 'c.csv'), 'when,amt,who\n05/01/2025,"1,5",a\n06/02/2025,"2,5",a\n')
    const r = await detectFileConfig('c.csv', { deps: { cwd: () => d } })
    expect(r.config).toEqual({
      type: 'csv',
      path: 'c.csv',
      options: { delimiter: ',', headerRow: 1 },
      fields: {},
    })
    expect(r.questions).toEqual([
      {
        property: '/fields/when/pattern',
        message: 'every date fits more than one pattern',
        options: ['MM/dd/yyyy', 'dd/MM/yyyy'].sort(),
      },
      {
        property: '/fields/amt',
        message: 'values such as "1,5" may be decimals with a comma separator',
        options: [{ type: 'decimal', decimalSeparator: ',' }],
      },
      {
        property: '/key/fields',
        message:
          'no column is unique across the sample; declare key.fields or omit key for a content hash',
      },
    ])
  })
  it('detects a title block and a legacy encoding with lower confidence', async () => {
    const d = dir()
    const greek = Buffer.from([0xc1, 0xe8, 0xde, 0xed, 0xe1])
    writeFileSync(
      join(d, 'c.csv'),
      Buffer.concat([
        Buffer.from('Report\n\nid,city\n1,'),
        greek,
        Buffer.from('\n2,'),
        greek,
        Buffer.from('\n'),
      ]),
    )
    const r = await detectFileConfig('c.csv', { deps: { cwd: () => d } })
    expect(r.config['options']).toMatchObject({
      headerRow: 3,
      encoding: expect.any(String) as string,
    })
    const enc = r.findings.find((f) => f.property === '/options/encoding')!
    expect(enc.confidence).toBeLessThan(1)
    expect(enc.alternatives?.length).toBeGreaterThan(0)
  })
  it('proposes an xlsx config with the sheet and a located header row', async () => {
    const d = dir()
    writeFileSync(
      join(d, 'w.xlsx'),
      buildXlsx({
        sheets: [
          {
            name: 'Data',
            rows: [
              ['Title', ''],
              ['', ''],
              ['id', 'when', 'amt'],
              [1, { date: '2025-01-05' }, 1.5],
              [2, { date: '2025-01-06' }, 2],
            ],
          },
        ],
      }),
    )
    const r = await detectFileConfig('w.xlsx', { deps: { cwd: () => d } })
    expect(r.type).toBe('xlsx')
    expect(r.config).toEqual({
      type: 'xlsx',
      path: 'w.xlsx',
      options: { sheet: 'Data', headerRow: 3 },
      fields: { id: { type: 'integer' }, when: { type: 'date' }, amt: { type: 'decimal' } },
      key: { fields: ['id'] },
    })
  })
  it('proposes json configs: root array, nested array, ndjson', async () => {
    const d = dir()
    writeFileSync(join(d, 'a.json'), '[{"id":1},{"id":2}]')
    writeFileSync(join(d, 'n.json'), '{"data":{"items":[{"id":1}]}}')
    writeFileSync(join(d, 'l.ndjson'), '{"id":1}\n{"id":2}\n')
    expect((await detectFileConfig('a.json', { deps: { cwd: () => d } })).config).toEqual({
      type: 'json',
      path: 'a.json',
      options: {},
      fields: { id: { type: 'integer' } },
      key: { fields: ['id'] },
    })
    expect(
      (await detectFileConfig('n.json', { deps: { cwd: () => d } })).config['options'],
    ).toEqual({
      records: 'data.items',
    })
    expect(
      (await detectFileConfig('l.ndjson', { deps: { cwd: () => d } })).config['options'],
    ).toEqual({ lines: true })
  })
  it('locates the header below a multi-row title block and never echoes the block', async () => {
    const d = dir()
    writeFileSync(
      join(d, 'w.xlsx'),
      buildXlsx({
        sheets: [
          {
            name: 'Sheet1',
            rows: [
              ['Transaction Details', 'Platinum Card / Dec 06, 2024 to Jan 05, 2025'],
              ['Prepared for', ''],
              ['JANE CARDHOLDER', ''],
              ['Account Number', ''],
              ['XXXX-XXXXXX-12345', ''],
              ['', ''],
              ['Date', 'Description', 'Amount', 'Reference'],
              ['05/01/2025', 'SHOP ONE', 12.3, 'AT1'],
              ['04/01/2025', 'SHOP TWO', 7, 'AT2'],
              ['03/01/2025', 'PAYMENT', -100, 'AT3'],
            ],
            padRowsTo: 20,
            padColumnsTo: 8,
            noDimension: true,
          },
        ],
      }),
    )
    const r = await detectFileConfig('w.xlsx', { deps: { cwd: () => d } })
    expect(r.config['options']).toMatchObject({ headerRow: 7 })
    const text = JSON.stringify(r)
    for (const leak of ['JANE', 'XXXX', 'Platinum', 'Transaction Details', 'SHOP']) {
      expect(text, leak).not.toContain(leak)
    }
  })
  it('proposes string, not integer, for a leading-zero identifier column', async () => {
    const d = dir()
    writeFileSync(join(d, 'c.csv'), 'id,v\n007,a\n008,b\n')
    const r = await detectFileConfig('c.csv', { deps: { cwd: () => d } })
    expect(r.config['fields']).toEqual({})
    expect(r.config['key']).toEqual({ fields: ['id'] })
  })
  it('never includes a sample value in findings or questions', async () => {
    const d = dir()
    writeFileSync(join(d, 'c.csv'), 'name\nSECRETVALUE\n')
    const r = await detectFileConfig('c.csv', { deps: { cwd: () => d } })
    expect(JSON.stringify(r)).not.toContain('SECRETVALUE')
  })
  it('an unreadable path is FileAccessError; an unknown type is ConfigError', async () => {
    const d = dir()
    await expect(detectFileConfig('missing.csv', { deps: { cwd: () => d } })).rejects.toMatchObject(
      {
        name: 'FileAccessError',
      },
    )
    writeFileSync(join(d, 'x.bin'), Buffer.from([0, 1, 2, 3]))
    await expect(detectFileConfig('x.bin', { deps: { cwd: () => d } })).rejects.toMatchObject({
      name: 'ConfigError',
    })
  })

  it('lists every column name, typed or not, and never a value', async () => {
    const d = dir()
    writeFileSync(join(d, 'a.csv'), 'id;Amount/Fee;note\n1;1.50;ZQX-SENTINEL\n2;2.25;other\n')
    const r = await detectFileConfig(join(d, 'a.csv'))
    expect(r.columns).toEqual(['id', 'Amount/Fee', 'note'])
    expect(JSON.stringify(r)).not.toContain('ZQX-SENTINEL')
  })
})
