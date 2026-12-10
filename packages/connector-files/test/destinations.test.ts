import type {
  DestinationEngineModule,
  JsonObject,
  JsonSchema,
  RowEnvelope,
  WriteDisposition,
} from '@portara-io/core'

import { DestinationConfigError, KEY_COLUMN } from '@portara-io/core'
import { destinationContract, expectGolden, makeEngineContext } from '@portara-io/testkit'
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { FileRef } from '../src/plan.js'

import { csvRows } from '../src/formats/csv.js'
import {
  csvDestination,
  type FileTargetConfig,
  jsonDestination,
  ndjsonDestination,
} from '../src/index.js'

type Mod = DestinationEngineModule<FileTargetConfig>

const ref = (path: string): FileRef => ({ name: path, path, size: 0, mtime: '', hash: '' })

async function readCsv(path: string): Promise<JsonObject[]> {
  const rows: string[][] = []
  for await (const r of csvRows(ref(path), {
    kind: 'csv',
    encoding: 'utf-8',
    delimiter: ',',
    quote: '"',
    escape: '"',
    headerRow: 1,
    nullTokens: [],
    relaxColumnCount: true,
  })) {
    if (r.cells.length > 0) rows.push(r.cells.map(String))
  }
  const [header = [], ...body] = rows
  return body.map((cells) =>
    Object.fromEntries(
      header.map((h, i) => {
        const v = cells[i] ?? ''
        return [h, /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v]
      }),
    ),
  )
}

const fetchAllOf = (id: string, path: string) => async (): Promise<JsonObject[]> => {
  if (id === 'csv') return readCsv(path)
  const text = readFileSync(path, 'utf8')
  if (id === 'json') return JSON.parse(text) as JsonObject[]
  return text
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => JSON.parse(l) as JsonObject)
}

const subject = (mod: Mod, file: string, writeModes: ('append' | 'merge' | 'replace')[]) => () => {
  const dir = mkdtempSync(join(tmpdir(), 'portara-dest-'))
  const path = join(dir, file)
  return Promise.resolve({
    create: async () => mod.create({ path }, makeEngineContext()),
    fetchAll: fetchAllOf(mod.manifest.id, path),
    stream: 't',
    typed: false,
    writeModes,
  })
}

// File targets do not detect duplicate keys on append (append = plain row
// appends; use merge), so the contract's append-duplicate test is gated off for all three.
const NO_DUP_DETECT: ('append' | 'merge' | 'replace')[] = ['merge', 'replace']
const h = { describe, it, expect: expect as never }
destinationContract(h, subject(ndjsonDestination, 'out.ndjson', NO_DUP_DETECT))
destinationContract(h, subject(csvDestination, 'out.csv', NO_DUP_DETECT))
destinationContract(h, subject(jsonDestination, 'out.json', NO_DUP_DETECT))

const schema: JsonSchema = {
  type: 'object',
  properties: { n: { type: 'integer' }, s: { type: 'string' } },
}
const env = (key: string, payload: JsonObject, ordinal: number): RowEnvelope => ({
  payload,
  meta: {
    idempotencyKey: key,
    sourceId: 'x',
    streamId: 't',
    runId: 'run',
    batchId: 'b',
    ordinal,
    extractedAt: '2026-01-01T00:00:00.000Z',
  },
})
const tmpPath = (file: string): string => join(mkdtempSync(join(tmpdir(), 'portara-dest-')), file)
const MERGE: WriteDisposition = { mode: 'merge', keys: [KEY_COLUMN] }

describe('file destination manifests', () => {
  it('declares ids, kind and write modes explicitly', () => {
    for (const m of [ndjsonDestination, csvDestination, jsonDestination]) {
      expect(m.manifest.kind).toBe('destination')
      expect(m.manifest.interface).toBe('file')
      expect(m.manifest.capabilities.merge).toBe(true)
      expect(m.manifest.capabilities.managedDdl).toBe(false)
      expect(m.manifest.examples.length).toBeGreaterThan(0)
    }
    expect(ndjsonDestination.manifest.id).toBe('ndjson')
    expect(csvDestination.manifest.id).toBe('csv')
    expect(jsonDestination.manifest.id).toBe('json')
    expect(ndjsonDestination.manifest.capabilities.writeModes).toEqual([
      'append',
      'merge',
      'replace',
    ])
    expect(csvDestination.manifest.capabilities.writeModes).toEqual(['append', 'merge', 'replace'])
    expect(jsonDestination.manifest.capabilities.writeModes).toEqual(['merge', 'replace'])
  })
})

describe('csv destination', () => {
  it('append against a file with a different header throws DestinationConfigError', async () => {
    const path = tmpPath('x.csv')
    writeFileSync(path, 'a,b\n1,2\n')
    const d = await csvDestination.create({ path }, makeEngineContext())
    await expect(d.prepare('t', schema, { mode: 'append' })).rejects.toBeInstanceOf(
      DestinationConfigError,
    )
    await expect(d.prepare('t', schema, { mode: 'append' })).rejects.toThrow(/csv header mismatch/)
  })

  it('append to a file with the expected header adds rows without a second header', async () => {
    const path = tmpPath('x.csv')
    const d = await csvDestination.create({ path }, makeEngineContext())
    await d.prepare('t', schema, { mode: 'append' })
    await d.writeBatch('t', [env('k1', { n: 1, s: 'a' }, 1)], { mode: 'append' })
    await d.writeBatch('t', [env('k2', { n: 2, s: 'b' }, 2)], { mode: 'append' })
    await d.finish?.('commit')
    expect(readFileSync(path, 'utf8')).toBe('_portara_key,n,s\nk1,1,a\nk2,2,b\n')
    expect(await d.count('t')).toBe(2)
  })

  it('replace keeps a column the stream does not have, as the SQL targets do', async () => {
    const path = tmpPath('x.csv')
    writeFileSync(path, '_portara_key,n,s,legacy_notes\nold,1,z,keep me\n')
    const d = await csvDestination.create({ path }, makeEngineContext())
    const diff = await d.diff('t', schema, { mode: 'replace' })
    expect(diff.extraColumns).toEqual(['legacy_notes'])
    await d.prepare('t', schema, { mode: 'replace' })
    await d.writeBatch('t', [env('k1', { n: 1, s: 'a' }, 1)], { mode: 'replace' })
    await d.finish?.('commit')
    // the column the diff reported is still there; its cell is empty for the new row
    expect(readFileSync(path, 'utf8')).toBe('_portara_key,n,s,legacy_notes\nk1,1,a,\n')
  })

  it('empty replace writes a header-only CSV (a valid empty target)', async () => {
    const path = tmpPath('x.csv')
    writeFileSync(path, '_portara_key,n,s\nold,1,z\n')
    const d = await csvDestination.create({ path }, makeEngineContext())
    await d.prepare('t', schema, { mode: 'replace' })
    await d.finish?.('commit')
    expect(readFileSync(path, 'utf8')).toBe('_portara_key,n,s\n')
    expect(await d.count('t')).toBe(0)
  })

  it('diff reports missing and extra columns on an existing file', async () => {
    const path = tmpPath('x.csv')
    writeFileSync(path, '_portara_key,n,old\n')
    const d = await csvDestination.create({ path }, makeEngineContext())
    const diff = await d.diff('t', schema, MERGE)
    expect(diff).toEqual({
      createTable: false,
      addColumns: [{ name: 's', type: 'column' }],
      alterColumns: [],
      extraColumns: ['old'],
      statements: [],
    })
  })

  it('serializes null, absent, boolean and nested values; quotes commas and newlines', async () => {
    const path = tmpPath('x.csv')
    const sch: JsonSchema = { type: 'object', properties: { a: {}, b: {}, c: {}, d: {}, e: {} } }
    const d = await csvDestination.create({ path }, makeEngineContext())
    await d.prepare('t', sch, MERGE)
    await d.writeBatch(
      't',
      [env('k', { a: null, b: true, c: { z: 1, y: [1] }, d: 'x,"y"\nz' }, 1)],
      MERGE,
    )
    await d.finish?.('commit')
    expect(readFileSync(path, 'utf8')).toBe(
      '_portara_key,a,b,c,d,e\nk,,true,"{""y"":[1],""z"":1}","x,""y""\nz",\n',
    )
    expect(await d.count('t')).toBe(1)
  })
})

describe('commit protocol', () => {
  it('replace stages in a temp file, leaves the target until commit, then cleans up', async () => {
    const path = tmpPath('x.ndjson')
    const dir = join(path, '..')
    const d = await ndjsonDestination.create({ path }, makeEngineContext({ runId: 'RUN1' }))
    await d.prepare('t', schema, MERGE)
    await d.writeBatch('t', [env('a', { n: 1 }, 1)], MERGE)
    await d.finish?.('commit')
    await d.prepare('t', schema, { mode: 'replace' })
    await d.writeBatch('t', [env('b', { n: 2 }, 2)], { mode: 'replace' })
    expect(readdirSync(dir).sort()).toEqual(['x.ndjson', 'x.ndjson.tmp-RUN1'])
    expect(readFileSync(path, 'utf8')).toContain('"a"')
    await d.finish?.('rollback')
    expect(readdirSync(dir)).toEqual(['x.ndjson'])
    expect(readFileSync(path, 'utf8')).toContain('"a"')
  })

  it('creates parent directories', async () => {
    const path = join(tmpPath('deep'), 'a', 'b', 'out.json')
    const d = await jsonDestination.create({ path }, makeEngineContext())
    await d.prepare('t', schema, MERGE)
    expect(existsSync(join(path, '..'))).toBe(true)
    expect(existsSync(path)).toBe(false)
    await d.finish?.('commit')
    expect(existsSync(path)).toBe(true)
  })

  it('json rejects append', async () => {
    const d = await jsonDestination.create({ path: tmpPath('x.json') }, makeEngineContext())
    await expect(d.prepare('t', schema, { mode: 'append' })).rejects.toBeInstanceOf(
      DestinationConfigError,
    )
  })
})

describe('review fixes', () => {
  it('csv refuses a payload field the schema has no column for', async () => {
    const path = tmpPath('x.csv')
    const d = await csvDestination.create({ path }, makeEngineContext())
    await d.prepare('t', schema, MERGE)
    await expect(
      d.writeBatch('t', [env('k', { n: 1, s: 'a', surprise: 1 }, 1)], MERGE),
    ).rejects.toThrow(/surprise/)
    await expect(
      d.writeBatch('t', [env('k', { n: 1, surprise: 1 }, 1)], MERGE),
    ).rejects.toBeInstanceOf(DestinationConfigError)
    await d.finish?.('rollback')
  })

  it('ndjson append adds rows per batch and keeps duplicate keys (no detection)', async () => {
    const path = tmpPath('x.ndjson')
    const d = await ndjsonDestination.create({ path }, makeEngineContext())
    const APPEND: WriteDisposition = { mode: 'append' }
    await d.prepare('t', schema, APPEND)
    await d.writeBatch('t', [env('k1', { n: 1 }, 1)], APPEND)
    await d.writeBatch('t', [env('k1', { n: 1 }, 2), env('k2', { n: 2 }, 3)], APPEND)
    await d.finish?.('commit')
    const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean)
    expect(lines.length).toBe(3)
    expect(lines.filter((l) => l.includes('"k1"')).length).toBe(2)
    expect(await d.count('t')).toBe(3)
  })

  for (const [mod, file] of [
    [ndjsonDestination, 'o.ndjson'],
    [csvDestination, 'o.csv'],
    [jsonDestination, 'o.json'],
  ] as [Mod, string][]) {
    for (const disposition of [MERGE, { mode: 'replace' } as WriteDisposition]) {
      it(`${mod.manifest.id} ${disposition.mode} rolled back on a fresh path leaves no file`, async () => {
        const path = tmpPath(file)
        const d = await mod.create({ path }, makeEngineContext())
        await d.prepare('t', schema, disposition)
        expect((await d.diff('t', schema, disposition)).createTable).toBe(false)
        await d.writeBatch('t', [env('k', { n: 1, s: 'a' }, 1)], disposition)
        expect(existsSync(path)).toBe(false)
        await d.finish?.('rollback')
        expect(readdirSync(join(path, '..'))).toEqual([])
      })
    }
  }

  it('merge with non-key keys is an actionable DestinationConfigError', async () => {
    const d = await ndjsonDestination.create({ path: tmpPath('x.ndjson') }, makeEngineContext())
    const bad: WriteDisposition = { mode: 'merge', keys: ['id'] }
    await expect(d.prepare('t', schema, bad)).rejects.toBeInstanceOf(DestinationConfigError)
    await expect(d.prepare('t', schema, bad)).rejects.toThrow(
      /set keys: \[_portara_key\] or omit keys/,
    )
  })

  it('csv header mismatch message suggests replace', async () => {
    const path = tmpPath('x.csv')
    writeFileSync(path, 'a,b\n')
    const d = await csvDestination.create({ path }, makeEngineContext())
    await expect(d.prepare('t', schema, { mode: 'append' })).rejects.toThrow(/write\.mode: replace/)
  })
})

describe('a half-written target is bad input, not a crash', () => {
  it('ndjson merge over a truncated last line names the line and fails exit-3 style', async () => {
    const path = tmpPath('x.ndjson')
    writeFileSync(path, '{"_portara_key":"k1","n":1}\n{"_portara_key":"k2","n":')
    const d = await ndjsonDestination.create({ path }, makeEngineContext())
    // caught by prepare: before a single row of the load is processed
    const err = await d.prepare('t', schema, MERGE).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(DestinationConfigError)
    expect((err as Error).message).toContain('line 2')
    expect((err as Error).message).toContain(path)
    expect((err as Error).message).toMatch(/write\.mode: replace/)
  })

  it('json merge over a malformed file, and over one that is not an array', async () => {
    for (const body of ['[{"_portara_key":"k1"', '{"_portara_key":"k1"}']) {
      const path = tmpPath('x.json')
      writeFileSync(path, body)
      const d = await jsonDestination.create({ path }, makeEngineContext())
      const err = await d.prepare('t', schema, MERGE).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(DestinationConfigError)
      expect((err as Error).message).toContain(path)
    }
  })

  it('ndjson append repairs a missing final newline instead of fusing two records', async () => {
    const path = tmpPath('x.ndjson')
    writeFileSync(path, '{"_portara_key":"k1","n":1}\n{"_portara_key":"k2","n":2}')
    const d = await ndjsonDestination.create({ path }, makeEngineContext())
    await d.prepare('t', schema, { mode: 'append' })
    await d.writeBatch('t', [env('k3', { n: 3, s: 'c' }, 1)], { mode: 'append' })
    await d.finish?.('commit')
    const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean)
    expect(lines).toHaveLength(3)
    for (const l of lines) expect(() => JSON.parse(l) as unknown).not.toThrow()
    expect(await d.count('t')).toBe(3)
  })

  it('ndjson append refuses a target whose last record is incomplete', async () => {
    const path = tmpPath('x.ndjson')
    writeFileSync(path, '{"_portara_key":"k1","n":1}\n{"_portara_key":"k2","n":')
    const d = await ndjsonDestination.create({ path }, makeEngineContext())
    const err = await d.prepare('t', schema, { mode: 'append' }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(DestinationConfigError)
    expect((err as Error).message).toMatch(/not a complete record/)
    // refused before a byte was written
    expect(readFileSync(path, 'utf8').endsWith('"n":')).toBe(true)
  })

  it('csv append repairs a missing final newline, and refuses a short last row', async () => {
    const whole = tmpPath('whole.csv')
    writeFileSync(whole, '_portara_key,n,s\nk1,1,a')
    const d = await csvDestination.create({ path: whole }, makeEngineContext())
    await d.prepare('t', schema, { mode: 'append' })
    await d.writeBatch('t', [env('k2', { n: 2, s: 'b' }, 1)], { mode: 'append' })
    await d.finish?.('commit')
    expect(readFileSync(whole, 'utf8')).toBe('_portara_key,n,s\nk1,1,a\nk2,2,b\n')

    const short = tmpPath('short.csv')
    writeFileSync(short, '_portara_key,n,s\nk1,1,a\nk2,2')
    const e = await csvDestination.create({ path: short }, makeEngineContext())
    await expect(e.prepare('t', schema, { mode: 'append' })).rejects.toBeInstanceOf(
      DestinationConfigError,
    )
  })
})

describe('golden files', () => {
  const rows = [
    env('k2', { n: 2, s: 'beta', extra: { z: 1, a: [true, null] } }, 2),
    env('k1', { n: 1, s: 'alpha' }, 1),
    env('k3', { n: 3, s: 'gamma, "quoted"' }, 3),
  ]
  const sch: JsonSchema = {
    type: 'object',
    properties: { n: { type: 'integer' }, s: { type: 'string' }, extra: { type: 'object' } },
  }
  for (const [mod, file] of [
    [ndjsonDestination, 'out.ndjson'],
    [csvDestination, 'out.csv'],
    [jsonDestination, 'out.json'],
  ] as [Mod, string][]) {
    it(`merge of three rows into ${mod.manifest.id}`, async () => {
      const path = tmpPath(file)
      const d = await mod.create({ path }, makeEngineContext())
      await d.prepare('t', sch, MERGE)
      await d.writeBatch('t', rows, MERGE)
      await d.finish?.('commit')
      await expectGolden(
        readFileSync(path, 'utf8').split('\n'),
        `test/golden/dest-${mod.manifest.id}.json`,
      )
    })
  }
})
