import type { FlrConfig } from '../../src/config.js'

export interface FlrCase {
  name: string
  file: string | Uint8Array
  config: Omit<FlrConfig, 'path'>
}

const columns = [
  { name: 'type', start: 1, length: 1 },
  { name: 'id', start: 2, length: 4 },
  { name: 'city', start: 6, length: 6 },
  { name: 'amount', start: 12, length: 9 },
]
const greek = Buffer.from([0xc1, 0xe8, 0xde, 0xed, 0xe1]) // Αθήνα in windows-1253

export const flrCases: FlrCase[] = [
  {
    name: '01-greek-skip-marker',
    file: Buffer.concat([
      Buffer.from('HEXPORT 2026-02-01  \r\nD0001'),
      greek,
      Buffer.from(
        ' 000001250\r\nX0000note  000000000\r\nD0002Patra 000000300\r\nT000000002          \r\n',
      ),
    ]),
    config: {
      options: {
        encoding: 'windows-1253',
        recordLength: 20,
        skipLines: 1,
        skipFooterLines: 1,
        include: { start: 1, length: 1, equals: 'D' },
        columns,
      },
      key: { fields: ['id'] },
    },
  },
  {
    name: '02-no-line-breaks',
    file: 'D0001Athens000001250D0002Patra 000000300',
    config: { options: { recordSeparator: 'none', recordLength: 20, columns } },
  },
  {
    name: '03-short-line-reject',
    file: 'D0001Athens000001250\nD0002Pat\nD0003Volos 000000100\n',
    config: { options: { columns }, onError: 'reject' },
  },
  {
    name: '04-implied-decimals',
    file: 'D0001Athens000001250\nD0002Patra -00000300\n',
    config: {
      options: { columns },
      fields: { amount: { type: 'decimal', impliedDecimals: 2 } },
    },
  },
]
