import { describe, expect, it } from 'vitest'

import { decodeStream } from '../src/decode.js'

async function* bytes(...chunks: Buffer[]): AsyncIterable<Buffer> {
  for (const c of chunks) yield c
}
async function text(it: AsyncIterable<string>): Promise<string> {
  let s = ''
  for await (const c of it) s += c
  return s
}

describe('decodeStream', () => {
  it('strips a UTF-8 BOM', async () => {
    expect(await text(decodeStream(bytes(Buffer.from('﻿a,b')), 'utf-8', 'f'))).toBe('a,b')
  })
  it('decodes windows-1253 Greek', async () => {
    // "Αθήνα" in windows-1253
    expect(
      await text(
        decodeStream(bytes(Buffer.from([0xc1, 0xe8, 0xde, 0xed, 0xe1])), 'windows-1253', 'f'),
      ),
    ).toBe('Αθήνα')
  })
  it('a UTF-16LE BOM overrides a utf-8 declaration', async () => {
    const b = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('ab', 'utf16le')])
    expect(await text(decodeStream(bytes(b), 'utf-8', 'f'))).toBe('ab')
  })
  it('splits multi-byte characters across chunks', async () => {
    const e = Buffer.from('é')
    expect(await text(decodeStream(bytes(e.subarray(0, 1), e.subarray(1)), 'utf-8', 'f'))).toBe('é')
  })
  it('fails closed on an invalid sequence', async () => {
    await expect(
      text(decodeStream(bytes(Buffer.from([0x41, 0xff, 0xfe, 0xfd])), 'utf-8', 'f')),
    ).rejects.toMatchObject({ name: 'FileParseError', row: 0 })
  })
  it('rejects an unknown encoding label as ConfigError', async () => {
    await expect(text(decodeStream(bytes(Buffer.from('a')), 'klingon', 'f'))).rejects.toMatchObject(
      { name: 'ConfigError' },
    )
  })
})
