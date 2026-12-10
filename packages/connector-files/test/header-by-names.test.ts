import { buildXlsx } from '@portara-io/testkit'
import { describe, expect, it } from 'vitest'

import { csvProfile, xlsxProfile } from '../src/engine.js'
import { dirWith, readAll } from './helpers/run.js'

const TITLED = 'Export of orders\nGenerated 2026-01-01\n\nDate,Amount,Note\n01/02/2026,5,x\n'

describe('header by column names', () => {
  it('csv: the header is the first row holding every required name', async () => {
    const d = dirWith({ 'a.csv': TITLED })
    const { rows } = await readAll(csvProfile(), d, {
      path: 'a.csv',
      options: { header: { required: ['Date', 'Amount'] } },
    })
    expect(rows.map((r) => r.payload)).toEqual([{ Date: '01/02/2026', Amount: '5', Note: 'x' }])
  })
  it('csv: headerRow 1 (the schema default the CLI fills in) is tolerated next to header', async () => {
    const d = dirWith({ 'a.csv': TITLED })
    const { rows } = await readAll(csvProfile(), d, {
      path: 'a.csv',
      options: { headerRow: 1, header: { required: ['Date', 'Amount'], searchRows: 20 } },
    })
    expect(rows).toHaveLength(1)
  })
  it('csv: any other headerRow next to header is a ConfigError', async () => {
    const d = dirWith({ 'a.csv': TITLED })
    await expect(
      readAll(csvProfile(), d, {
        path: 'a.csv',
        options: { headerRow: 4, header: { required: ['Date'] } },
      }),
    ).rejects.toMatchObject({ name: 'ConfigError' })
  })
  it('csv: no row with the names within searchRows fails the file', async () => {
    const d = dirWith({ 'a.csv': TITLED })
    await expect(
      readAll(csvProfile(), d, {
        path: 'a.csv',
        options: { header: { required: ['Date', 'Amount'], searchRows: 2 } },
      }),
    ).rejects.toMatchObject({ name: 'FileParseError' })
    await expect(
      readAll(csvProfile(), d, {
        path: 'a.csv',
        options: { header: { required: ['Date', 'Missing'] } },
      }),
    ).rejects.toMatchObject({ name: 'FileParseError' })
  })
  it('xlsx: the same option', async () => {
    const workbook = buildXlsx({
      sheets: [
        {
          name: 'S',
          rows: [
            ['Report', ''],
            ['', ''],
            ['Date', 'Amount'],
            ['01/02/2026', 5],
          ],
        },
      ],
    })
    const d = dirWith({ 'a.xlsx': workbook })
    const { rows } = await readAll(xlsxProfile(), d, {
      path: 'a.xlsx',
      options: { header: { required: ['Date', 'Amount'] } },
    })
    expect(rows.map((r) => r.payload)).toEqual([{ Date: '01/02/2026', Amount: 5 }])
  })
})
