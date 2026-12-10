import { unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'

import { buildXlsx } from '../src/xlsx-builder.js'

describe('buildXlsx', () => {
  it('produces a zip with workbook, sheet, shared strings and styles, sheet first by default', () => {
    const buf = buildXlsx({
      sheets: [
        {
          name: 'Sheet1',
          rows: [
            ['a', 1],
            ['b', { date: '2025-01-01' }],
          ],
        },
      ],
    })
    const entries = Object.keys(unzipSync(buf))
    expect(entries.indexOf('xl/worksheets/sheet1.xml')).toBeLessThan(
      entries.indexOf('xl/sharedStrings.xml'),
    )
    expect(entries).toContain('xl/workbook.xml')
    expect(entries).toContain('xl/styles.xml')
    expect(entries).toContain('[Content_Types].xml')
  })
  it('puts shared strings first on request and marks 1904 workbooks', () => {
    const buf = buildXlsx({
      sheets: [{ name: 'S', rows: [['a']] }],
      sharedStringsFirst: true,
      date1904: true,
    })
    const z = unzipSync(buf)
    const keys = Object.keys(z)
    expect(keys.indexOf('xl/sharedStrings.xml')).toBeLessThan(
      keys.indexOf('xl/worksheets/sheet1.xml'),
    )
    expect(Buffer.from(z['xl/workbook.xml']!).toString()).toContain('date1904="1"')
  })
})
