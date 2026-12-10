import type { WorkbookSpec } from '@portara-io/testkit'

import type { XlsxConfig } from '../../src/config.js'

export interface XlsxCase {
  name: string
  workbook: WorkbookSpec
  config: Omit<XlsxConfig, 'path'>
  error?: { name: string; row?: number; column?: string }
}

// NOTE for developers and AI agents: a made-up workbook in the shape of a card statement
// export (a title block above the header row). It copies no real provider's file; keep
// real company names out of fixtures.
const statementLike: WorkbookSpec = {
  sheets: [
    {
      name: 'Sheet1',
      rows: [
        ['Transaction Details', 'Gold Card / Dec 06, 2024 to Jan 05, 2025'],
        ['Prepared for', ''],
        ['A NAME', ''],
        ['Account Number', ''],
        ['XXXX-XXXXXX-12345', ''],
        ['', ''],
        ['Date', 'Description', 'Amount', 'Reference'],
        ['05/01/2025', 'SHOP ONE          LONDON', 12.3, 'AT250050001'],
        ['04/01/2025', 'SHOP TWO          LONDON', 7, 'AT250040002'],
        ['03/01/2025', 'PAYMENT RECEIVED - THANK YOU', -100, 'AT250030003'],
      ],
      padRowsTo: 30,
      padColumnsTo: 8,
      noDimension: true,
    },
  ],
}

const one = (rows: WorkbookSpec['sheets'][number]['rows']): WorkbookSpec => ({
  sheets: [{ name: 'S', rows }],
})

export const xlsxCases: XlsxCase[] = [
  {
    name: '19-statement-layout',
    workbook: statementLike,
    config: {
      options: { headerRow: 7 },
      fields: {
        Date: { type: 'date', pattern: 'dd/MM/yyyy' },
        Amount: { type: 'decimal', scale: 2 },
      },
      key: { fields: ['Reference'] },
    },
  },
  {
    name: '20-dates-1900',
    workbook: one([
      ['d', 'dt'],
      [{ date: '2025-01-01' }, { date: '2025-01-01T12:00:00Z' }],
    ]),
    config: { fields: { d: { type: 'date' }, dt: { type: 'datetime' } } },
  },
  {
    name: '20-dates-1904',
    workbook: { ...one([['d'], [{ date: '2025-01-01' }]]), date1904: true },
    config: { fields: { d: { type: 'date' } } },
  },
  {
    name: '21-rich-and-inline',
    workbook: one([['t'], [{ rich: ['Hello ', 'World'] }], [{ inline: 'plain' }]]),
    config: {},
  },
  {
    name: '22-sheet-before-sst',
    workbook: { ...one([['t'], ['x']]), sharedStringsFirst: false },
    config: {},
  },
  {
    name: '22b-sst-before-sheet',
    workbook: { ...one([['t'], ['x']]), sharedStringsFirst: true },
    config: {},
  },
  {
    name: 'xlsx-stray-value',
    workbook: one([
      ['a', ''],
      ['1', 'stray'],
    ]),
    config: {},
    error: { name: 'FileParseError', row: 2, column: '2' },
  },
]
