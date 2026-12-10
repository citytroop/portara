import {
  assertMergeKeys,
  columnKindOf,
  DestinationConfigError,
  DestinationWriteError,
  KEY_COLUMN,
  type ColumnKind,
  type ConnectorManifest,
  type DestinationConnector,
  type DestinationEngineModule,
  type EngineContext,
  type JsonSchema,
  type JsonValue,
  type RowEnvelope,
  type SchemaDiff,
  type WriteDisposition,
  type WriteResult,
} from '@portara-io/core'
import { sql, type ControlledTransaction, type Transaction } from 'kysely'

import { connect, type Db } from './connect.js'
import { parseTable, renderDiff, type ExistingColumn, type TableRef } from './ddl.js'
import { mysqlDialect, postgresDialect, type SqlDialect } from './dialect.js'
import { tableColumns } from './introspect.js'
import { mysqlManifest, postgresManifest } from './manifest.js'

export interface SqlTargetConfig {
  connection: string
  table: string
}

type Executor = Db | Transaction<Record<string, Record<string, unknown>>>
type Tx = ControlledTransaction<Record<string, Record<string, unknown>>>
type Row = Record<string, unknown>

/** Bound parameters per statement stay far below both drivers' 65535 limit. */
const MAX_PARAMS = 30_000

const rowError = (message: string): DestinationWriteError =>
  new DestinationWriteError(message, { scope: 'row' })

class SqlDestination implements DestinationConnector {
  private readonly db: Db
  private readonly ref: TableRef
  private readonly table: string
  private kinds: Map<string, ColumnKind> | undefined
  private tx: Tx | undefined
  private savepoints = 0

  constructor(
    private readonly dialect: SqlDialect,
    config: SqlTargetConfig,
    ctx: EngineContext,
  ) {
    this.ref = parseTable(config.table)
    this.table =
      this.ref.schema === undefined ? this.ref.table : `${this.ref.schema}.${this.ref.table}`
    this.db = connect(dialect.id, config.connection, ctx.logger)
  }

  // ---- errors -----------------------------------------------------------

  /** Classify a driver error. `forceRun` for DDL/introspection, where a "row" has no meaning. */
  private wrap(err: unknown, forceRun = false): DestinationWriteError {
    if (err instanceof DestinationWriteError) return err
    const message = err instanceof Error ? err.message : String(err)
    const raw = err as { code?: unknown; errno?: unknown } | null
    const code = raw?.code ?? raw?.errno
    const detail: JsonValue | undefined =
      typeof code === 'string' || typeof code === 'number' ? { code } : undefined
    const c = this.dialect.classify(err)
    if (forceRun || c.scope === 'run')
      return new DestinationWriteError(message, {
        scope: 'run',
        ...(detail === undefined ? {} : { detail }),
        cause: err,
      })
    return new DestinationWriteError(message, {
      scope: 'row',
      errorClass: c.errorClass,
      ...(detail === undefined ? {} : { detail }),
      cause: err,
    })
  }

  // ---- diff / prepare ---------------------------------------------------

  private async introspect(): Promise<{
    existing: ExistingColumn[] | undefined
    unique: string[][]
  }> {
    const schema = this.ref.schema ?? null
    const t = this.ref.table
    const cols = await tableColumns(this.db, this.dialect, this.ref.schema, t)
    if (cols.length === 0) return { existing: undefined, unique: [] }
    const existing = cols.map(({ name, dataType }) => ({ name, dataType }))
    if (this.dialect.id === 'postgres') {
      // Full, valid, non-expression unique indexes only: those are valid ON CONFLICT targets.
      const idx = await sql<{ idx: string; col: string }>`
        select i.relname as idx, a.attname as col
        from pg_index x
        join pg_class tc on tc.oid = x.indrelid
        join pg_class i on i.oid = x.indexrelid
        join pg_namespace n on n.oid = tc.relnamespace
        -- key columns only: INCLUDE columns (pg >= 11, indnkeyatts) are not part of the conflict target
        cross join lateral unnest(x.indkey::int2[]) with ordinality as k(attnum, ord)
        join pg_attribute a on a.attrelid = tc.oid and a.attnum = k.attnum
          and k.ord <= coalesce((to_jsonb(x) ->> 'indnkeyatts')::int, x.indnatts)
        where x.indisunique and x.indisvalid and x.indpred is null and x.indexprs is null
          and tc.relname = ${t} and n.nspname = coalesce(${schema}::text, current_schema())`.execute(
        this.db,
      )
      return { existing, unique: groupIndexes(idx.rows) }
    }
    const idx = await sql<{ idx: string; col: string | null; sub: number | null }>`
      select index_name as idx, column_name as col, sub_part as sub
      from information_schema.statistics
      where non_unique = 0 and table_schema = coalesce(${schema}, database()) and table_name = ${t}`.execute(
      this.db,
    )
    // Prefix and functional parts do not make the full column unique.
    const bad = new Set(idx.rows.filter((r) => r.col === null || r.sub !== null).map((r) => r.idx))
    return {
      existing,
      unique: groupIndexes(
        idx.rows.filter((r) => !bad.has(r.idx)).map((r) => ({ idx: r.idx, col: r.col as string })),
      ),
    }
  }

  async diff(
    _stream: string,
    schema: JsonSchema,
    disposition: WriteDisposition,
  ): Promise<SchemaDiff> {
    this.checkMergeKeys(schema, disposition)
    let found: Awaited<ReturnType<SqlDestination['introspect']>>
    try {
      found = await this.introspect()
    } catch (e) {
      throw this.wrap(e, true)
    }
    return renderDiff({
      dialect: this.dialect,
      ref: this.ref,
      schema,
      disposition,
      ...(found.existing === undefined
        ? {}
        : { existing: found.existing, existingUniqueIndexes: found.unique }),
    })
  }

  async prepare(stream: string, schema: JsonSchema, disposition: WriteDisposition): Promise<void> {
    const diff = await this.diff(stream, schema, disposition)
    for (const statement of diff.statements) {
      try {
        await sql.raw(statement).execute(this.db)
      } catch (e) {
        throw this.wrap(e, true)
      }
    }
    await this.checkMergeIndex(disposition)
    this.kinds = new Map(
      Object.entries(propsOf(schema))
        .filter(([name]) => name !== KEY_COLUMN)
        .map(([name, prop]) => [name, columnKindOf(prop)]),
    )
  }

  private checkMergeKeys(schema: JsonSchema, disposition: WriteDisposition): void {
    assertMergeKeys(disposition)
    if (disposition.mode !== 'merge') return
    const props = propsOf(schema)
    for (const k of disposition.keys)
      if (k !== KEY_COLUMN && !(k in props))
        throw new DestinationConfigError(`merge key "${k}" is not a column of the stream schema`)
  }

  /**
   * After the DDL has run, the declared merge keys must be backed by a unique index:
   * it is what makes the upsert mean what the recipe says. Postgres refuses the write
   * without one, but MySQL's ON DUPLICATE KEY UPDATE ignores the column list and would
   * merge on the primary key instead, writing rows that match no declared key.
   */
  private async checkMergeIndex(disposition: WriteDisposition): Promise<void> {
    if (disposition.mode !== 'merge') return
    const want = new Set(disposition.keys.filter((k) => k !== KEY_COLUMN))
    if (want.size === 0) return // KEY_COLUMN alone: the primary key covers it
    let unique: string[][]
    try {
      ;({ unique } = await this.introspect())
    } catch (e) {
      throw this.wrap(e, true)
    }
    const covered = unique.some(
      (cols) => cols.length === want.size && cols.every((c) => want.has(c)),
    )
    if (!covered)
      throw new DestinationConfigError(
        `merge keys ${[...want].join(', ')} are not covered by a unique index on ${this.table}; ` +
          `an upsert on them cannot be guaranteed`,
      )
  }

  // ---- writes -----------------------------------------------------------

  private bind(kind: ColumnKind, name: string, v: unknown): unknown {
    if (v === undefined || v === null) return null
    switch (kind) {
      case 'json':
        return JSON.stringify(v)
      case 'timestamp': {
        // Offset-less strings would parse in the host's zone: not deterministic, so rejected.
        if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$|(Z|[+-]\d{2}(:?\d{2})?)$/i.test(v))
          throw rowError(
            `invalid date-time in column ${name}: expected an ISO-8601 string with a zone or offset`,
          )
        const d = new Date(v)
        if (Number.isNaN(d.getTime())) throw rowError(`invalid date-time in column ${name}`)
        return d
      }
      case 'boolean':
        if (this.dialect.id !== 'mysql') return v
        if (typeof v !== 'boolean') throw rowError(`column ${name}: expected a boolean`)
        return v ? 1 : 0
      default:
        return v
    }
  }

  private bindRow(kinds: Map<string, ColumnKind>, row: RowEnvelope): Row {
    for (const k of Object.keys(row.payload))
      if (!kinds.has(k)) throw rowError(`field "${k}" is not a column of the stream schema`)
    const out: Row = { [KEY_COLUMN]: row.meta.idempotencyKey }
    for (const [name, kind] of kinds) out[name] = this.bind(kind, name, row.payload[name])
    return out
  }

  async writeBatch(
    _stream: string,
    rows: RowEnvelope[],
    disposition: WriteDisposition,
  ): Promise<WriteResult> {
    const kinds = this.kinds
    if (kinds === undefined)
      throw new DestinationWriteError('writeBatch called before prepare', { scope: 'run' })
    if (rows.length === 0) return { written: 0, failed: [] }
    const bound = rows.map((r) => this.bindRow(kinds, r))
    const batch = disposition.mode === 'merge' ? dedupe(bound, disposition.keys) : bound

    if (disposition.mode === 'replace') {
      await this.writeReplace(batch)
    } else {
      try {
        await this.db.transaction().execute(async (trx) => {
          await this.insert(trx, batch, disposition)
        })
      } catch (e) {
        throw this.wrap(e)
      }
    }
    // `written` counts input rows, not distinct rows: in-batch duplicates were superseded, not lost.
    return { written: rows.length, failed: [] }
  }

  private async writeReplace(batch: Row[]): Promise<void> {
    if (this.tx === undefined) {
      let tx: Tx | undefined
      try {
        tx = await this.db.startTransaction().execute()
        await tx.deleteFrom(this.table).execute()
      } catch (e) {
        await tx
          ?.rollback()
          .execute()
          .catch(() => undefined)
        throw this.wrap(e, true)
      }
      this.tx = tx
    }
    const tx = this.tx
    const sp = `b${this.savepoints++}`
    try {
      await sql.raw(`SAVEPOINT ${sp}`).execute(tx)
      await this.insert(tx, batch, { mode: 'append' })
      await sql.raw(`RELEASE SAVEPOINT ${sp}`).execute(tx)
    } catch (e) {
      try {
        await sql.raw(`ROLLBACK TO SAVEPOINT ${sp}`).execute(tx)
      } catch (rollbackErr) {
        // The transaction itself is unusable: nothing row-level can be said about it.
        throw this.wrap(rollbackErr, true)
      }
      throw this.wrap(e)
    }
  }

  private async insert(ex: Executor, batch: Row[], disposition: WriteDisposition): Promise<void> {
    const first = batch[0]
    if (first === undefined) return
    const cols = Object.keys(first)
    const step = Math.max(1, Math.floor(MAX_PARAMS / cols.length))
    for (let i = 0; i < batch.length; i += step) {
      let q = ex.insertInto(this.table).values(batch.slice(i, i + step))
      if (disposition.mode === 'merge') {
        const targets = disposition.keys
        let set = cols.filter((c) => !targets.includes(c))
        if (set.length === 0) set = [KEY_COLUMN]
        q =
          this.dialect.id === 'postgres'
            ? q.onConflict((oc) =>
                oc
                  .columns(targets)
                  .doUpdateSet(Object.fromEntries(set.map((c) => [c, sql`excluded.${sql.id(c)}`]))),
              )
            : q.onDuplicateKeyUpdate(
                Object.fromEntries(set.map((c) => [c, sql`values(${sql.id(c)})`])),
              )
      }
      await q.execute()
    }
  }

  async count(_stream: string): Promise<number> {
    try {
      const r = await sql<{
        c: string | number | bigint
      }>`select count(*) as c from ${sql.table(this.table)}`.execute(this.tx ?? this.db)
      return Number(r.rows[0]?.c ?? 0)
    } catch (e) {
      throw this.wrap(e, true)
    }
  }

  async finish(outcome: 'commit' | 'rollback'): Promise<void> {
    const tx = this.tx
    if (tx === undefined) return
    this.tx = undefined
    this.savepoints = 0
    try {
      await (outcome === 'commit' ? tx.commit() : tx.rollback()).execute()
    } catch (e) {
      throw this.wrap(e, true)
    }
  }

  async close(): Promise<void> {
    // A crash path may reach close() with a replace transaction still open; release its client.
    await this.finish('rollback').catch(() => undefined)
    await this.db.destroy()
  }
}

function propsOf(schema: JsonSchema): Record<string, JsonSchema> {
  return ((schema as { properties?: Record<string, JsonSchema> }).properties ?? {}) as Record<
    string,
    JsonSchema
  >
}

function groupIndexes(rows: { idx: string; col: string }[]): string[][] {
  const by = new Map<string, string[]>()
  for (const r of rows) by.set(r.idx, [...(by.get(r.idx) ?? []), r.col])
  return [...by.values()]
}

/**
 * Within one batch the last row for a conflict identity wins, as sequential upserts would.
 * Postgres otherwise rejects the statement ("cannot affect row a second time").
 */
function dedupe(rows: Row[], keys: string[]): Row[] {
  const seen = new Map<string, Row>()
  rows.forEach((r, i) => {
    const vals = keys.map((k) => r[k])
    // A NULL never conflicts in SQL, so such rows keep their own identity.
    seen.set(vals.some((v) => v === null) ? `#${i}` : JSON.stringify(vals), r)
  })
  return seen.size === rows.length ? rows : [...seen.values()]
}

function moduleOf(
  dialect: SqlDialect,
  manifest: ConnectorManifest,
): DestinationEngineModule<SqlTargetConfig> {
  return { manifest, create: (config, ctx) => new SqlDestination(dialect, config, ctx) }
}

export const postgresEngine = moduleOf(postgresDialect, postgresManifest)
export const mysqlEngine = moduleOf(mysqlDialect, mysqlManifest)
