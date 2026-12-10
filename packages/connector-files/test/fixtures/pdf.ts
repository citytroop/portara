import { buildPdf, type PdfText } from '@portara-io/testkit'

import type { PdfConfig, PdfOptions } from '../../src/config.js'

export interface PdfCase {
  name: string
  file: Uint8Array
  config: Omit<PdfConfig, 'path'>
}

export const head = (y: number): PdfText[] => [
  { x: 40, y, text: 'Date' },
  { x: 100, y, text: 'Description' },
  { x: 400, y, text: 'Amount' },
]
/** One table row; the amount is right-aligned to x 470, as statements print it. */
export const row = (y: number, date: string, desc: string, amount: string): PdfText[] => [
  { x: 40, y, text: date },
  { x: 100, y, text: desc },
  { x: 470 - 6 * amount.length, y, text: amount },
]

export const OPTIONS: PdfOptions = {
  header: { required: ['Date', 'Description', 'Amount'] },
  columns: [
    { name: 'Date', from: 40, to: 95 },
    { name: 'Description', from: 95, to: 380 },
    { name: 'Amount', from: 380, to: 470 },
  ],
  rowAnchor: 'Date',
  ignoreLines: ['^Page \\d+ of \\d+$'],
  endBefore: '^Closing balance',
}

export const PAGE_1: PdfText[] = [
  { x: 40, y: 50, text: 'ACME BANK (statement)' },
  ...head(100),
  ...row(120, '01/02/2026', 'SHOP ONE', '12.30'),
  { x: 100, y: 132, text: 'LONDON GB' },
  ...row(150, '02/02/2026', 'CAFE TWO', '-3.50'),
  { x: 250, y: 800, text: 'Page 1 of 3' },
]
export const PAGE_2: PdfText[] = [
  ...head(100),
  ...row(120, '03/02/2026', 'SHOP THREE', '7.00'),
  { x: 40, y: 140, text: 'Closing balance' },
  { x: 400, y: 140, text: '15.80' },
  { x: 250, y: 800, text: 'Page 2 of 3' },
]
export const PAGE_3: PdfText[] = [
  { x: 40, y: 100, text: 'Notes: nothing to report' },
  { x: 250, y: 800, text: 'Page 3 of 3' },
]

const typed = {
  Date: { type: 'date', pattern: 'dd/MM/yyyy' },
  Amount: { type: 'decimal' },
} as const

export const pdfCases: PdfCase[] = [
  {
    name: '01-one-page',
    file: buildPdf([
      {
        texts: [
          ...head(100),
          ...row(120, '01/02/2026', 'SHOP ONE', '12.30'),
          ...row(140, '02/02/2026', 'CAFE TWO', '-3.50'),
        ],
      },
    ]),
    config: { options: OPTIONS, fields: typed },
  },
  {
    name: '02-three-pages-wrapped',
    file: buildPdf([{ texts: PAGE_1 }, { texts: PAGE_2 }, { texts: PAGE_3 }]),
    config: { options: OPTIONS, fields: typed },
  },
  {
    name: '03-header-once',
    file: buildPdf([
      { texts: PAGE_1 },
      {
        texts: [
          { x: 40, y: 30, text: 'ACME BANK' },
          ...row(120, '03/02/2026', 'SHOP THREE', '7.00'),
        ],
      },
    ]),
    config: {
      options: {
        ...OPTIONS,
        header: { required: ['Date', 'Description', 'Amount'], repeats: false },
        area: { top: 60, bottom: 790 },
      },
      fields: typed,
    },
  },
  {
    name: '04-stray-text-reject',
    file: buildPdf([
      {
        texts: [
          ...head(100),
          ...row(120, '01/02/2026', 'OK', '1.00'),
          ...row(140, '02/02/2026', 'BAD', '2.00'),
          { x: 500, y: 140, text: 'stray' },
          ...row(160, '03/02/2026', 'OK TOO', '3.00'),
        ],
      },
    ]),
    config: { options: OPTIONS, fields: typed, onError: 'reject' },
  },
]
