import {
  ERROR_CODES,
  errorCode,
  KEY_COLUMN,
  type DestinationConnector,
  type JsonObject,
  type JsonSchema,
  type RowEnvelope,
  type WriteDisposition,
  type WriteResult,
} from '@portara-io/core'

import type { ContractHarness } from './source-engine.js'

export interface DestinationContractSubject {
  /** Fresh connector against a clean (absent) target. */
  create(): Promise<DestinationConnector>
  /** Every recorded flat row, any order; the suite sorts by _portara_key. */
  fetchAll(): Promise<JsonObject[]>
  stream: string
  /** A payload for column {n:'integer'} the target must reject at row scope, when the target types columns. */
  poisonPayload?: JsonObject
  /** Target enforces column types / supports widening diffs (SQL yes, files no). */
  typed: boolean
  /**
   * Write modes the target supports. Omitted means all three. When provided and it
   * lacks 'append' (file targets such as json), the append-duplicate test is skipped.
   */
  writeModes?: ('append' | 'merge' | 'replace')[]
}

const MERGE: WriteDisposition = { mode: 'merge', keys: [KEY_COLUMN] }
const REPLACE: WriteDisposition = { mode: 'replace' }
const APPEND: WriteDisposition = { mode: 'append' }

const schema: JsonSchema = {
  type: 'object',
  properties: { n: { type: 'integer' }, s: { type: 'string' } },
}

/** Fixed extractedAt keeps file-target goldens byte-stable. */
const env = (key: string, payload: JsonObject, ordinal: number): RowEnvelope => ({
  payload,
  meta: {
    idempotencyKey: key,
    sourceId: 'contract',
    streamId: 't',
    runId: 'run',
    batchId: 'batch',
    ordinal,
    extractedAt: '2026-01-01T00:00:00.000Z',
  },
})

const numbered = (ns: number[], prefix = 'k'): RowEnvelope[] =>
  ns.map((n) => env(`${prefix}${n}`, { n, s: `v${n}` }, n))

const byKey = (rows: JsonObject[]): JsonObject[] =>
  [...rows].sort((a, b) => String(a[KEY_COLUMN]).localeCompare(String(b[KEY_COLUMN])))

/** A write's result, or what it threw, untouched: a foreign error keeps its fields. */
async function attempt(
  fn: () => Promise<WriteResult>,
): Promise<{ ok: true; result: WriteResult } | { ok: false; error: unknown }> {
  try {
    return { ok: true, result: await fn() }
  } catch (error) {
    return { ok: false, error }
  }
}

/**
 * A `DestinationWriteError` at row scope, recognised by `code` and read
 * structurally as the load engine does: a plugin's copy of `@portara-io/core` may
 * differ from this one, so `instanceof` would refuse a correct destination.
 */
function expectRowWriteError(expect: ContractHarness['expect'], error: unknown): void {
  expect(errorCode(error)).toBe(ERROR_CODES.destinationWrite)
  expect((error as { scope?: unknown }).scope).toBe('row')
}

/**
 * The shared destination contract. Every destination connector runs this against its
 * own target (see AGENTS.md); each `it` gets a fresh subject from `make()`.
 */
export function destinationContract(
  h: ContractHarness,
  make: () => Promise<DestinationContractSubject>,
): void {
  const { describe, it, expect } = h

  /** prepare + one writeBatch + finish('commit'). */
  const load = async (
    dest: DestinationConnector,
    stream: string,
    rows: RowEnvelope[],
    disposition: WriteDisposition,
  ): Promise<void> => {
    await dest.prepare(stream, schema, disposition)
    await dest.writeBatch(stream, rows, disposition)
    await dest.finish?.('commit')
  }

  describe('destination contract', () => {
    it('prepare executes diff().statements: re-diff is empty', async () => {
      const s = await make()
      const dest = await s.create()
      const first = await dest.diff(s.stream, schema, MERGE)
      expect(first.createTable).toBe(true)
      await dest.prepare(s.stream, schema, MERGE)
      const again = await dest.diff(s.stream, schema, MERGE)
      expect(again.createTable).toBe(false)
      expect(again.addColumns).toEqual([])
      expect(again.alterColumns).toEqual([])
      expect(again.statements).toEqual([])
    })

    it('prepare is idempotent', async () => {
      const s = await make()
      const dest = await s.create()
      await dest.prepare(s.stream, schema, MERGE)
      await dest.prepare(s.stream, schema, MERGE)
      expect((await dest.diff(s.stream, schema, MERGE)).statements).toEqual([])
    })

    it('merge twice leaves identical rows and count', async () => {
      const s = await make()
      const dest = await s.create()
      await load(dest, s.stream, numbered([1, 2, 3, 4, 5]), MERGE)
      const a = byKey(await s.fetchAll())
      expect(a.length).toBe(5)
      await load(dest, s.stream, numbered([1, 2, 3, 4, 5]), MERGE)
      expect(byKey(await s.fetchAll())).toEqual(a)
      expect(await dest.count(s.stream)).toBe(5)
    })

    it('merge updates the row with the same key', async () => {
      const s = await make()
      const dest = await s.create()
      await load(dest, s.stream, [env('k1', { n: 1, s: 'a' }, 1)], MERGE)
      await load(dest, s.stream, [env('k1', { n: 2, s: 'b' }, 2)], MERGE)
      const rows = await s.fetchAll()
      expect(rows.length).toBe(1)
      expect(rows[0]?.['n']).toBe(2)
      expect(rows[0]?.['s']).toBe('b')
      expect(await dest.count(s.stream)).toBe(1)
    })

    it('append of a duplicate key is rejected at row scope', async () => {
      const s = await make()
      if (s.writeModes && !s.writeModes.includes('append')) return
      const dest = await s.create()
      await load(dest, s.stream, [env('k1', { n: 1, s: 'a' }, 1)], APPEND)
      const outcome = await attempt(() =>
        dest.writeBatch(s.stream, [env('k1', { n: 1, s: 'a' }, 2)], APPEND),
      )
      if (!outcome.ok) expectRowWriteError(expect, outcome.error)
      else expect(outcome.result.failed.length).toBeGreaterThanOrEqual(1)
      await dest.finish?.('rollback')
    })

    it('replace replaces the table contents atomically', async () => {
      const s = await make()
      const dest = await s.create()
      await load(dest, s.stream, numbered([1, 2, 3], 'a'), MERGE)
      expect((await s.fetchAll()).length).toBe(3)
      expect(await dest.count(s.stream)).toBe(3)
      await load(dest, s.stream, numbered([4, 5], 'b'), REPLACE)
      const rows = byKey(await s.fetchAll())
      expect(rows.map((r) => r[KEY_COLUMN])).toEqual(['b4', 'b5'])
      expect(rows.map((r) => r['n'])).toEqual([4, 5])
      expect(await dest.count(s.stream)).toBe(2)
    })

    it('replace rollback restores the previous contents', async () => {
      const s = await make()
      const dest = await s.create()
      await load(dest, s.stream, numbered([1, 2, 3], 'a'), MERGE)
      const before = byKey(await s.fetchAll())
      await dest.prepare(s.stream, schema, REPLACE)
      await dest.writeBatch(s.stream, numbered([4, 5], 'b'), REPLACE)
      await dest.finish?.('rollback')
      expect(byKey(await s.fetchAll())).toEqual(before)
      expect(await dest.count(s.stream)).toBe(3)
    })

    it('widening a column is one alterColumn, then converges', async () => {
      const s = await make()
      if (!s.typed) return
      const dest = await s.create()
      const narrow: JsonSchema = { type: 'object', properties: { n: { type: 'integer' } } }
      const wide: JsonSchema = { type: 'object', properties: { n: { type: 'number' } } }
      await dest.prepare(s.stream, narrow, MERGE)
      const diff = await dest.diff(s.stream, wide, MERGE)
      expect(diff.alterColumns.length).toBe(1)
      expect(diff.alterColumns[0]?.name).toBe('n')
      await dest.prepare(s.stream, wide, MERGE)
      expect((await dest.diff(s.stream, wide, MERGE)).statements).toEqual([])
    })

    it('a bad value fails at row scope, not run scope', async () => {
      const s = await make()
      if (!s.poisonPayload) return
      const dest = await s.create()
      await dest.prepare(s.stream, schema, MERGE)
      const outcome = await attempt(() =>
        dest.writeBatch(s.stream, [env('bad', s.poisonPayload as JsonObject, 1)], MERGE),
      )
      await dest.finish?.('rollback')
      expect(outcome.ok).toBe(false)
      if (!outcome.ok) expectRowWriteError(expect, outcome.error)
    })
  })
}
