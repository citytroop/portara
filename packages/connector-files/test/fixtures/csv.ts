import type { CsvConfig } from '../../src/config.js'

export interface CsvCase {
  name: string
  file: string | Buffer
  config: Omit<CsvConfig, 'path'>
  error?: { name: string; row?: number }
}

const g = (s: string): Buffer => Buffer.from(s, 'utf8')
const win1253 = (...bytes: number[]): Buffer => Buffer.from(bytes)

export const csvCases: CsvCase[] = [
  { name: '01-utf8-bom', file: '﻿id,name\n1,Ada\n', config: { key: { fields: ['id'] } } },
  {
    name: '02-windows-1253',
    file: Buffer.concat([g('id,city\n1,'), win1253(0xc1, 0xe8, 0xde, 0xed, 0xe1), g('\n')]),
    config: { options: { encoding: 'windows-1253' } },
  },
  {
    name: '03-utf16le-bom',
    file: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('id,name\n1,Ada\n', 'utf16le')]),
    config: {},
  },
  {
    name: '04-semicolon-decimal-comma',
    file: 'id;amount\n1;1.234,50\n2;-0,5\n',
    config: { options: { delimiter: ';' }, fields: { amount: { type: 'decimal', locale: 'de' } } },
  },
  { name: '05-quoted-newlines', file: 'id,note\n1,"line one\nline two"\n', config: {} },
  { name: '06-doubled-quotes', file: 'id,note\n1,"say ""hi"""\n', config: {} },
  {
    name: '07-title-block',
    file: 'Export of customers\nGenerated 2026-01-01\n\nid,name\n1,Ada\n',
    config: { options: { headerRow: 4 } },
  },
  {
    name: '08-no-header',
    file: '1,Ada\n2,Grace\n',
    config: { options: { headerRow: 0, columns: ['id', 'name'] } },
  },
  { name: '09-mixed-line-endings', file: 'id,name\r\n1,Ada\n2,Grace\r\n', config: {} },
  { name: '10-trailing-empty-rows', file: 'id,name\n1,Ada\n\n \n\n', config: {} },
  { name: '11-exact-repeats', file: 'v\nx\nx\ny\nx\n', config: {} },
  {
    name: '12-short-row-fail',
    file: 'a,b\n1\n',
    config: {},
    error: { name: 'FileParseError', row: 2 },
  },
  { name: '13-short-row-reject', file: 'a,b\n1\n2,3\n', config: { onError: 'reject' } },
  {
    name: '14-null-tokens',
    file: 'id,v\n1,NULL\n2,-\n3,\n',
    config: { options: { nullTokens: ['', 'NULL', '-'] }, fields: { id: { type: 'integer' } } },
  },
  {
    name: '15-leading-zero-ids',
    file: 'id,big\n007,12345678901234567890\n',
    config: { fields: { id: { type: 'string' }, big: { type: 'string' } } },
  },
  {
    name: '16-ambiguous-dates-declared',
    file: 'd\n05/01/2025\n06/02/2025\n',
    config: { fields: { d: { type: 'date', pattern: 'dd/MM/yyyy' } } },
  },
  {
    name: '17-invalid-bytes',
    file: Buffer.from([0x69, 0x64, 0x0a, 0x41, 0xff, 0xfe, 0xfd, 0x0a]),
    config: {},
    error: { name: 'FileParseError', row: 0 },
  },
  {
    name: '18-tab-delimited',
    file: 'id\tname\n1\tAda\n',
    config: { options: { delimiter: '\t' } },
  },
  {
    name: '25-header-by-names',
    file: 'Export of orders\nGenerated 2026-01-01\n\nDate,Amount\n01/02/2026,5\n02/02/2026,7\n',
    config: { options: { header: { required: ['Date', 'Amount'] } } },
  },
  {
    name: '26-field-map-all-operations',
    file: 'Order No,First,Last,St,Account #,Total\nA1,Ada,Lovelace,A,-12345,12.50\nA2,Grace,,D,none,3.00\n',
    config: {
      fields: { Total: { type: 'decimal' } },
      fieldMap: {
        orderId: 'Order No',
        origin: { const: 'legacy-erp' },
        fullName: { concat: ['First', 'Last'], separator: ' ' },
        status: { lookup: 'St', table: { A: 'active', D: 'deleted' }, default: 'unknown' },
        cardSuffix: { capture: 'Account #', pattern: '^-(\\d+)$' },
        total: { negate: 'Total' },
        'who.first': { first: ['Last', 'First'] },
      },
      key: { fields: ['orderId'] },
    },
  },
  {
    name: '27-debit-credit-first',
    file: 'Date,Debit,Credit\n01/02/2026,"12,50",\n02/02/2026,,"100,00"\n',
    config: {
      fields: {
        Date: { type: 'date', pattern: 'dd/MM/yyyy' },
        Debit: { type: 'decimal', locale: 'el' },
        Credit: { type: 'decimal', locale: 'el' },
      },
      fieldMap: { date: 'Date', amount: { first: ['Credit', { negate: 'Debit' }] } },
    },
  },
  {
    name: '28-indicator-negate',
    file: 'Date,Amount,Ind\n2026-02-01,12.50,D\n2026-02-02,100.00,C\n',
    config: {
      fields: { Amount: { type: 'decimal' } },
      fieldMap: {
        date: 'Date',
        amount: { negate: 'Amount', when: 'Ind', negative: ['D'], positive: ['C'] },
      },
    },
  },
]
