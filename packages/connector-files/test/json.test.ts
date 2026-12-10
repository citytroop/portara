import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { FileRef, FormatSpec } from '../src/plan.js'

import { jsonRecords } from '../src/formats/json.js'

type JsonSpec = Extract<FormatSpec, { kind: 'json' }>
const spec = (o: Partial<JsonSpec> = {}): JsonSpec => ({
  kind: 'json',
  encoding: 'utf-8',
  lines: false,
  ...o,
})
function fileOf(content: string): FileRef {
  const d = mkdtempSync(join(tmpdir(), 'portara-json-'))
  const path = join(d, 'f.json')
  writeFileSync(path, content)
  return { name: 'f.json', path, size: 1, mtime: 'm', hash: 'h' }
}
async function all(it: AsyncIterable<unknown>): Promise<unknown[]> {
  const out: unknown[] = []
  for await (const x of it) out.push(x)
  return out
}

describe('jsonRecords', () => {
  it('streams a root array, numbering records from 1', async () => {
    const f = fileOf('[{"a":1},{"a":2}]')
    expect(await all(jsonRecords(f, spec()))).toEqual([
      { values: { a: 1 }, file: f, row: 1 },
      { values: { a: 2 }, file: f, row: 2 },
    ])
  })
  it('follows a dotted records path', async () => {
    const f = fileOf('{"meta":{},"data":{"items":[{"a":1}]}}')
    expect(await all(jsonRecords(f, spec({ records: 'data.items' })))).toEqual([
      { values: { a: 1 }, file: f, row: 1 },
    ])
  })
  it('an empty array yields nothing', async () => {
    expect(await all(jsonRecords(fileOf('[]'), spec()))).toEqual([])
  })
  it('a non-object element is a failure; a missing path or non-array root is a FileParseError', async () => {
    const f = fileOf('[1]')
    expect(await all(jsonRecords(f, spec()))).toEqual([
      { file: 'f.json', row: 1, reason: 'record is not a JSON object' },
    ])
    await expect(all(jsonRecords(fileOf('{"a":1}'), spec()))).rejects.toMatchObject({
      name: 'FileParseError',
    })
    await expect(
      all(jsonRecords(fileOf('{"a":1}'), spec({ records: 'x.y' }))),
    ).rejects.toMatchObject({
      name: 'FileParseError',
      reason: expect.stringContaining('x.y') as string,
    })
  })
  it('NDJSON: one record per line, blank lines skipped, a bad line is a failure with its line number', async () => {
    const f = fileOf('{"a":1}\n\n{"a":2}\nnot json\n')
    expect(await all(jsonRecords(f, spec({ lines: true })))).toEqual([
      { values: { a: 1 }, file: f, row: 1 },
      { values: { a: 2 }, file: f, row: 3 },
      { file: 'f.json', row: 4, reason: expect.stringContaining('invalid JSON') as string },
    ])
  })
  it('malformed JSON in array mode is a FileParseError', async () => {
    await expect(all(jsonRecords(fileOf('[{"a":1},'), spec()))).rejects.toMatchObject({
      name: 'FileParseError',
    })
  })
})
