import type { JsonObject, JsonValue } from '@portara-io/core'

import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { Readable } from 'node:stream'
import chain from 'stream-chain'
import { parser } from 'stream-json'
import { pick } from 'stream-json/filters/pick.js'
import { streamArray } from 'stream-json/streamers/stream-array.js'

import type { ParseFailure } from '../errors.js'
import type { FileRef, FormatSpec, RawRecord } from '../plan.js'

import { decodeStream } from '../decode.js'
import { FileParseError } from '../errors.js'

type JsonSpec = Extract<FormatSpec, { kind: 'json' }>

const isObject = (v: unknown): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function decoded(file: FileRef, spec: JsonSpec): Readable {
  return Readable.from(decodeStream(createReadStream(file.path), spec.encoding, file.name))
}

async function* lines(file: FileRef, spec: JsonSpec): AsyncIterable<RawRecord | ParseFailure> {
  const rl = createInterface({ input: decoded(file, spec), crlfDelay: Infinity })
  let row = 0
  for await (const line of rl) {
    row++
    if (line.trim() === '') continue
    let v: JsonValue
    try {
      v = JSON.parse(line) as JsonValue
    } catch (err) {
      // V8's message quotes the input; only the position is kept, so no cell value leaves the reader.
      const at = /at position (\d+)/.exec((err as Error).message)?.[1]
      yield {
        file: file.name,
        row,
        reason: at === undefined ? 'invalid JSON' : `invalid JSON at column ${Number(at) + 1}`,
      }
      continue
    }
    if (!isObject(v)) {
      yield { file: file.name, row, reason: 'record is not a JSON object' }
      continue
    }
    yield { values: v, file, row }
  }
}

interface Token {
  name: string
}
interface Item {
  key: number
  value: unknown
}

async function* array(file: FileRef, spec: JsonSpec): AsyncIterable<RawRecord | ParseFailure> {
  const notArray = new FileParseError({
    file: file.name,
    row: 0,
    reason:
      spec.records === undefined
        ? 'the document root is not an array (set options.records to the array path)'
        : `no array at options.records "${spec.records}"`,
  })
  let first: string | undefined
  // The first token reaching the streamer must open an array; anything else
  // (an object root, a scalar) can never be records.
  const guard = (token: Token): Token => {
    if (first === undefined) {
      first = token.name
      if (first !== 'startArray') throw notArray
    }
    return token
  }
  const steps: unknown[] = [decoded(file, spec), parser()]
  if (spec.records !== undefined) steps.push(pick({ filter: spec.records }))
  steps.push(guard, streamArray())
  const pipeline = chain(steps as Parameters<typeof chain>[0])
  let row = 0
  try {
    for await (const item of pipeline as AsyncIterable<Item>) {
      row = item.key + 1
      if (!isObject(item.value)) {
        yield { file: file.name, row, reason: 'record is not a JSON object' }
        continue
      }
      yield { values: item.value, file, row }
    }
  } catch (err) {
    const name = (err as Error).name
    if (name === 'FileParseError' || name === 'ConfigError') throw err
    // The streaming parser's message may quote the input; the record position is kept instead.
    throw new FileParseError({
      file: file.name,
      row,
      reason:
        row === 0 ? 'invalid JSON before the first record' : `invalid JSON after record ${row}`,
    })
  }
  if (first === undefined) throw notArray
}

/** Records of a JSON file: array mode (root or `records` path) or NDJSON (`lines`). */
export function jsonRecords(
  file: FileRef,
  spec: JsonSpec,
): AsyncIterable<RawRecord | ParseFailure> {
  return spec.lines ? lines(file, spec) : array(file, spec)
}
