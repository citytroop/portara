import {
  DestinationWriteError,
  KEY_COLUMN,
  columnKindOf,
  type DestinationConnector,
  type JsonObject,
  type JsonSchema,
  type RowEnvelope,
  type SchemaDiff,
  type WriteDisposition,
  type WriteResult,
} from '@portara-io/core'

export interface MemoryDestinationOptions {
  /** Return a message to make that row fail at row scope (simulates a constraint violation). */
  failOn?: (row: RowEnvelope) => string | undefined
  /** Pre-existing table: column name → kind string, to exercise diff/widen. */
  existing?: Record<string, string>
}

export interface MemoryDestination extends DestinationConnector {
  /** stream → key → flat recorded row ({_portara_key, ...payload}). */
  tables: Map<string, Map<string, JsonObject>>
  /** Every "DDL statement" prepare executed (strings from diff). */
  executed: string[]
  finished?: 'commit' | 'rollback'
}

/** Widening ladder: a column may only move to a later kind. */
const LADDER = ['integer', 'number', 'string']

function wanted(schema: JsonSchema): [string, string][] {
  const props = (schema as { properties?: Record<string, JsonSchema> }).properties ?? {}
  return [
    [KEY_COLUMN, 'string'],
    ...Object.entries(props).map(([name, p]): [string, string] => [name, columnKindOf(p)]),
  ]
}

export function memoryDestination(opts: MemoryDestinationOptions = {}): MemoryDestination {
  const columns = new Map<string, Map<string, string>>()
  const staged = new Map<string, Map<string, JsonObject>>()

  const columnsOf = (stream: string): Map<string, string> | undefined => {
    const known = columns.get(stream)
    if (known) return known
    if (!opts.existing) return undefined
    const seeded = new Map(Object.entries(opts.existing))
    columns.set(stream, seeded)
    return seeded
  }
  const tableOf = (stream: string): Map<string, JsonObject> => {
    let t = dest.tables.get(stream)
    if (!t) dest.tables.set(stream, (t = new Map()))
    return t
  }

  const stagedOf = (stream: string): Map<string, JsonObject> => {
    let t = staged.get(stream)
    if (!t) staged.set(stream, (t = new Map()))
    return t
  }

  const dest: MemoryDestination = {
    tables: new Map(),
    executed: [],

    diff(stream, schema): Promise<SchemaDiff> {
      const have = columnsOf(stream)
      const cols = wanted(schema)
      const diff: SchemaDiff = {
        createTable: !have,
        addColumns: [],
        alterColumns: [],
        extraColumns: [],
        statements: [],
      }
      if (!have) {
        diff.statements.push(
          `create table ${stream} (${cols.map(([n, k]) => `${n} ${k}`).join(', ')})`,
        )
      } else {
        for (const [name, kind] of cols) {
          const cur = have.get(name)
          if (cur === undefined) {
            diff.addColumns.push({ name, type: kind })
            diff.statements.push(`add column ${name} ${kind}`)
          } else if (LADDER.indexOf(kind) > LADDER.indexOf(cur) && LADDER.includes(cur)) {
            diff.alterColumns.push({ name, from: cur, to: kind })
            diff.statements.push(`alter column ${name} ${cur} -> ${kind}`)
          }
        }
        const names = new Set(cols.map(([n]) => n))
        diff.extraColumns = [...have.keys()].filter((n) => !names.has(n))
      }
      return Promise.resolve(diff)
    },

    async prepare(stream, schema, disposition): Promise<void> {
      const diff = await this.diff(stream, schema, disposition)
      const have = columnsOf(stream) ?? new Map<string, string>()
      for (const [name, kind] of wanted(schema)) {
        if (diff.createTable || !have.has(name) || diff.alterColumns.some((a) => a.name === name)) {
          have.set(name, kind)
        }
      }
      columns.set(stream, have)
      tableOf(stream)
      this.executed.push(...diff.statements)
    },

    writeBatch(stream, rows, disposition: WriteDisposition): Promise<WriteResult> {
      try {
        for (const row of rows) {
          const message = opts.failOn?.(row)
          if (message !== undefined) throw new DestinationWriteError(message, { scope: 'row' })
        }
        const target = disposition.mode === 'replace' ? stagedOf(stream) : tableOf(stream)
        // Validate the whole batch before mutating: a failing batch writes nothing.
        if (disposition.mode === 'append') {
          const seen = new Set<string>()
          for (const row of rows) {
            const key = row.meta.idempotencyKey
            if (target.has(key) || seen.has(key)) {
              throw new DestinationWriteError('duplicate key', { scope: 'row' })
            }
            seen.add(key)
          }
        }
        for (const row of rows) {
          const flat: JsonObject = { [KEY_COLUMN]: row.meta.idempotencyKey, ...row.payload }
          let key = row.meta.idempotencyKey
          if (disposition.mode === 'merge') {
            const keys = disposition.keys
            if (!(keys.length === 1 && keys[0] === KEY_COLUMN)) {
              const hit = [...target].find(([, r]) =>
                keys.every((k) => JSON.stringify(r[k]) === JSON.stringify(flat[k])),
              )
              if (hit) key = hit[0]
            }
          }
          target.set(key, flat)
        }
        return Promise.resolve({ written: rows.length, failed: [] })
      } catch (e) {
        return Promise.reject(e instanceof Error ? e : new Error(String(e)))
      }
    },

    count(stream): Promise<number> {
      return Promise.resolve(dest.tables.get(stream)?.size ?? 0)
    },

    finish(outcome): Promise<void> {
      if (outcome === 'commit') {
        // replace = delete-all then insert the staged rows, atomically
        for (const [stream, rows] of staged) dest.tables.set(stream, rows)
      }
      staged.clear()
      dest.finished = outcome
      return Promise.resolve()
    },
  }
  return dest
}
