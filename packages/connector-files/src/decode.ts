import { TextDecoder } from 'node:util'

import { ConfigError, FileParseError } from './errors.js'

const UTF8_BOM = [0xef, 0xbb, 0xbf]

function bomOf(first: Buffer): { encoding: string; length: number } | undefined {
  if (
    first.length >= 3 &&
    first[0] === UTF8_BOM[0] &&
    first[1] === UTF8_BOM[1] &&
    first[2] === UTF8_BOM[2]
  ) {
    return { encoding: 'utf-8', length: 3 }
  }
  if (first.length >= 2 && first[0] === 0xff && first[1] === 0xfe) {
    return { encoding: 'utf-16le', length: 2 }
  }
  if (first.length >= 2 && first[0] === 0xfe && first[1] === 0xff) {
    return { encoding: 'utf-16be', length: 2 }
  }
  return undefined
}

/**
 * Bytes to text: the declared encoding, fatal on an invalid sequence, BOM
 * stripped. A UTF-16 BOM wins over a `utf-8` declaration, because a file that
 * starts with one cannot be UTF-8 and the BOM is unambiguous.
 */
export async function* decodeStream(
  bytes: AsyncIterable<Buffer>,
  encoding: string,
  file: string,
): AsyncIterable<string> {
  let decoder: TextDecoder | undefined
  let pending: Buffer | undefined
  const open = (label: string): TextDecoder => {
    try {
      return new TextDecoder(label, { fatal: true, ignoreBOM: true })
    } catch {
      throw new ConfigError(`unknown encoding "${label}"`)
    }
  }
  const decode = (chunk: Buffer, stream: boolean): string => {
    try {
      return (decoder as TextDecoder).decode(chunk, { stream })
    } catch {
      throw new FileParseError({
        file,
        row: 0,
        reason: `invalid byte sequence for encoding ${encoding}`,
      })
    }
  }
  const start = (head: Buffer): Buffer => {
    const bom = bomOf(head)
    decoder = open(bom !== undefined && bom.encoding !== 'utf-8' ? bom.encoding : encoding)
    return head.subarray(bom?.length ?? 0)
  }
  for await (const chunk of bytes) {
    if (decoder === undefined) {
      pending = pending === undefined ? chunk : Buffer.concat([pending, chunk])
      if (pending.length < 3) continue
      const rest = start(pending)
      pending = undefined
      if (rest.length > 0) yield decode(rest, true)
      continue
    }
    yield decode(chunk, true)
  }
  if (decoder === undefined) {
    const rest = start(pending ?? Buffer.alloc(0))
    const text = decode(rest, false)
    if (text.length > 0) yield text
    return
  }
  const tail = decode(Buffer.alloc(0), false)
  if (tail.length > 0) yield tail
}
