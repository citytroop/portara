import {
  columnSchemaOf,
  KeyComputer,
  newBatchId,
  NO_CURSOR,
  RejectsWriter,
  type ConnectorManifest,
  type Cursor,
  type EngineContext,
  type JsonObject,
  type JsonSchema,
  type KeyStrategy,
  type RowEnvelope,
  type SourceBatch,
  type SourceEngine,
  type SourceEngineModule,
  type StreamDescriptor,
} from '@portara-io/core'
import { sql, type CompiledQuery } from 'kysely'

import { connectSource, type Db } from './connect.js'
import { mysqlDialect, postgresDialect, type SqlDialect } from './dialect.js'
import { introspectTable, type TableInfo } from './introspect.js'
import { mysqlSourceManifest, postgresSourceManifest } from './manifest.js'
import {
  leadingNullQuery,
  nthLeadingQuery,
  pageQuery,
  parseOverlap,
  partitionRangeQuery,
  planSource,
  SqlSourceConfigError,
  SqlSourceReadError,
  type LeadingBound,
  type PageBoundary,
  type ResolvedOrder,
  type SourcePlan,
  type SqlSourceConfig,
} from './source-plan.js'

const DEFAULT_BATCH_SIZE = 1000
const DEFAULT_STATEMENT_TIMEOUT_MS = 300_000
const DEFAULT_MAX_REJECTS = 100

/** A table resolved against information_schema: what discover describes and read pages by. */
interface ResolvedTable {
  info: TableInfo
  cursorField: string | undefined
  /** The natural key; undefined when the read keys by content hash. */
  keyFields: string[] | undefined
  /** What a read orders by: cursor + primary key, or (no primary key) cursor + sortable columns. */
  orderColumns: string[]
}

/** Everything one read needs, resolved on its own session. */
interface ReadPlan {
  order: ResolvedOrder
  /** The order columns are a unique key (cursor + primary key): tuple paging, else partitions. */
  unique: boolean
  cursorField: string | undefined
  /** The cursor column holds dates or timestamps (overlap and `incremental.start` apply). */
  temporal: 'date' | 'timestamp' | undefined
  /** The cursor column's type is known (a table); a query's is judged by its values' shape. */
  kindKnown: boolean
  key: KeyStrategy
  /** A row value as the WHERE clause must bind it against its column. */
  bind: (column: string, value: unknown) => unknown
}

type Row = Record<string, unknown>

class SqlSource implements SourceEngine {
  private readonly plan: SourcePlan
  private readonly db: Db

  constructor(
    private readonly dialect: SqlDialect,
    private readonly config: SqlSourceConfig,
    private readonly ctx: EngineContext,
  ) {
    // Both fail before any socket is opened (pools connect lazily).
    this.plan = planSource(config)
    this.db = connectSource(dialect.id, config.connection, ctx.logger)
  }

  async discover(): Promise<StreamDescriptor[]> {
    const { plan } = this
    if (plan.kind === 'query') {
      // A query is not introspected: its shape is known only once rows arrive.
      const keyFields = this.queryKeyFields()
      return [
        {
          name: plan.stream,
          ...(keyFields === undefined ? {} : { keyFields }),
          ...(plan.declaredCursorField === undefined
            ? {}
            : { cursorField: plan.declaredCursorField }),
          supportsIncremental: plan.declaredCursorField !== undefined,
        },
      ]
    }

    const { info, cursorField, keyFields } = await this.resolveTable(this.db)
    return [
      {
        name: plan.stream,
        schema: schemaOf(info, plan.columns),
        ...(keyFields === undefined ? {} : { keyFields }),
        ...(cursorField === undefined ? {} : { cursorField }),
        supportsIncremental: cursorField !== undefined,
      },
    ]
  }

  /** A query's natural key: the declared `key.fields`, else none (content hash). */
  private queryKeyFields(): string[] | undefined {
    const { key } = this.config
    if (key?.fields !== undefined) return key.fields
    if (key?.strategy === 'natural')
      throw new SqlSourceConfigError('source: key.strategy natural on a query needs key.fields')
    return undefined
  }

  /** Introspect the table and check the configuration against it (fails closed). */
  private async resolveTable(db: Db): Promise<ResolvedTable> {
    const { plan, config } = this
    const table = plan.table as string
    const info = await introspectTable(db, this.dialect, plan.schema, table)
    const where = plan.schema === undefined ? '' : ` in ${plan.schema}`
    if (info.columns.length === 0)
      throw new SqlSourceConfigError(`source: table "${table}" not found${where}`)
    const known = new Set(info.columns.map((c) => c.name))
    const absent = (what: string, names: string[]): void => {
      const missing = names.filter((n) => !known.has(n))
      if (missing.length > 0)
        throw new SqlSourceConfigError(
          `source: ${what} ${missing.map((n) => `"${n}"`).join(', ')} not a column of table "${table}"${where}`,
        )
    }
    absent('columns', plan.columns ?? [])
    if (plan.declaredCursorField !== undefined) absent('cursorField', [plan.declaredCursorField])
    absent('key.fields', config.key?.fields ?? [])

    const { primaryKey } = info
    const cursorField =
      plan.declaredCursorField ?? (primaryKey.length === 1 ? primaryKey[0] : undefined)
    const keyFields =
      config.key?.fields ??
      (config.key?.strategy === 'content-hash' || primaryKey.length === 0 ? undefined : primaryKey)
    if (keyFields === undefined && config.key?.strategy === 'natural')
      throw new SqlSourceConfigError(
        `source: key.strategy natural needs key.fields: table "${table}"${where} has no primary key`,
      )

    // Every row must carry the values the read orders by and keys on.
    if (plan.columns !== undefined) {
      const selected = new Set(plan.columns)
      const needed = [
        ...new Set([
          ...(cursorField === undefined ? [] : [cursorField]),
          ...primaryKey,
          ...(keyFields ?? []),
        ]),
      ]
      const omitted = needed.filter((n) => !selected.has(n))
      if (omitted.length > 0)
        throw new SqlSourceConfigError(
          `source: columns must include ${omitted.map((n) => `"${n}"`).join(', ')} (cursor, primary key and key fields order and key every row)`,
        )
    }

    // Paging binds a column's values back into comparisons; an approximate float does not
    // survive that round trip (a bound 0.1 never equals a stored float4 0.1).
    const byName = new Map(info.columns.map((c) => [c.name, c]))
    const approx = (c: string | undefined): boolean =>
      c !== undefined && approximate(byName.get(c)?.dataType ?? '')
    if (approx(cursorField))
      throw new SqlSourceConfigError(
        `source: cursor column "${cursorField as string}" is an approximate float (${byName.get(cursorField as string)?.dataType ?? ''}); pick an exact-typed cursor column (integer, numeric/decimal, date, timestamp or text)`,
      )
    let orderColumns: string[]
    if (primaryKey.length > 0)
      orderColumns = [
        ...(cursorField === undefined ? [] : [cursorField]),
        ...primaryKey.filter((c) => c !== cursorField),
      ]
    else {
      // No key to break ties: order by every selected column the database can sort, led by
      // an exact-typed one (the partition column is bound back into comparisons).
      const selected = plan.columns ?? info.columns.map((c) => c.name)
      const sortable = selected.filter(
        (c) => c !== cursorField && orderable(this.dialect, byName.get(c)?.dataType ?? ''),
      )
      const rest = [...sortable.filter((c) => !approx(c)), ...sortable.filter((c) => approx(c))]
      orderColumns = [...(cursorField === undefined ? [] : [cursorField]), ...rest]
      if (orderColumns.length === 0 || approx(orderColumns[0]))
        throw new SqlSourceConfigError(
          `source: table "${table}"${where} has no primary key and no exact-typed column to page by; declare an exact-typed cursorField (integer, numeric/decimal, date, timestamp or text)`,
        )
    }
    return { info, cursorField, keyFields, orderColumns }
  }

  /** Order, key strategy and value binding of one read, resolved on its session. */
  private async readPlan(db: Db): Promise<ReadPlan> {
    const { plan, dialect } = this
    if (plan.kind === 'query') {
      const cursorField = plan.declaredCursorField
      const keyFields = this.queryKeyFields()
      const orderColumns = [
        ...(cursorField === undefined ? [] : [cursorField]),
        ...plan.orderBy.filter((c) => c !== cursorField),
      ]
      return {
        // A query's columns are unknown until rows arrive: nullable, unique-ness unproven.
        order: { schema: undefined, orderColumns, leadingNullable: true },
        unique: false,
        cursorField,
        temporal: undefined,
        kindKnown: false,
        key:
          keyFields === undefined
            ? { kind: 'content-hash' }
            : { kind: 'natural', fields: keyFields },
        bind: (_column, value) => value,
      }
    }

    const { info, cursorField, keyFields, orderColumns } = await this.resolveTable(db)
    const byName = new Map(info.columns.map((c) => [c.name, c]))
    const { primaryKey } = info
    const leading = byName.get(orderColumns[0] as string)
    const cursorColumn = cursorField === undefined ? undefined : byName.get(cursorField)
    return {
      order: { schema: plan.schema, orderColumns, leadingNullable: leading?.nullable ?? true },
      unique: primaryKey.length > 0,
      cursorField,
      temporal:
        cursorColumn === undefined
          ? undefined
          : cursorColumn.kind === 'timestamp'
            ? 'timestamp'
            : cursorColumn.dataType.toLowerCase() === 'date'
              ? 'date'
              : undefined,
      kindKnown: true,
      key:
        keyFields === undefined ? { kind: 'content-hash' } : { kind: 'natural', fields: keyFields },
      bind: (column, value) => bindValue(dialect, byName.get(column), value),
    }
  }

  /**
   * Keyset pages over one read-only session. A table keyed by its primary key pages on the
   * (cursor, primary key) tuple; any other order pages by whole partitions of its leading
   * column. Each batch's cursor is its last row's cursor value: the database's order is
   * authoritative, values are never compared in the engine.
   */
  async *read(stream: StreamDescriptor, cursor?: Cursor): AsyncIterable<SourceBatch> {
    const { plan, config, dialect, ctx } = this
    if (stream.name !== plan.stream)
      throw new SqlSourceConfigError(
        `source: no stream "${stream.name}" (this source reads "${plan.stream}")`,
      )
    const batchSize = config.batchSize ?? DEFAULT_BATCH_SIZE
    const timeoutMs = config.statementTimeoutMs ?? DEFAULT_STATEMENT_TIMEOUT_MS
    const session = await openReadSession(this.db, dialect, timeoutMs)
    let threw = false
    try {
      const { conn } = session
      const rp = await this.readPlan(conn)
      const run = async (q: CompiledQuery): Promise<Row[]> => (await conn.executeQuery<Row>(q)).rows
      // Before page 1, on the read's own snapshot: rows NULL in the cursor column, which no
      // keyset comparison ever matches, are surfaced on every read instead of lost silently.
      if (rp.cursorField !== undefined) await this.probeNullCursor(conn, rp, stream.name)
      const emit = this.batcher(rp, stream.name)
      const start = startOf(cursor, rp, config)
      const { order } = rp
      const lead = order.orderColumns[0] as string

      // Progress guard: a bound value that does not compare as the database stored it (a query's
      // binary or wide-numeric order column) would repeat a page or skip ahead. A boundary that
      // fails to advance, or a range that should hold rows and holds none, fails the read.
      const stalled = (detail: string): SqlSourceReadError =>
        new SqlSourceReadError(
          `source: "${stream.name}" stopped advancing at ${detail}; its order columns (${order.orderColumns.map((c) => `"${c}"`).join(', ')}) must be exact-typed and non-binary so their values bind back into comparisons`,
        )

      if (rp.unique) {
        let boundary: PageBoundary | undefined =
          start === undefined ? undefined : { values: [rp.bind(lead, start)], inclusive: true }
        let previous: string | undefined
        for (;;) {
          const rows = await run(pageQuery(conn, dialect, plan, order, boundary, batchSize))
          if (rows.length > 0) yield emit(rows)
          if (rows.length < batchSize) break
          const last = rows[rows.length - 1] as Row
          const position = JSON.stringify(order.orderColumns.map((c) => last[c]))
          if (position === previous) throw stalled(`page boundary ${position}`)
          previous = position
          boundary = {
            values: order.orderColumns.map((c) => rp.bind(c, last[c])),
            inclusive: false,
          }
        }
        return
      }

      let lower: LeadingBound | undefined =
        start === undefined ? undefined : { value: rp.bind(lead, start), inclusive: true }
      let lowerAt: string | undefined // the exclusive lower bound's value, as read
      for (;;) {
        const [nth] = await run(nthLeadingQuery(conn, dialect, plan, order, lower, batchSize))
        const at = nth === undefined ? undefined : JSON.stringify(nth[lead])
        if (at !== undefined && at === lowerAt) throw stalled(`partition ${at}`)
        const upper = nth === undefined ? undefined : { value: rp.bind(lead, nth[lead]) }
        const rows = await run(partitionRangeQuery(conn, dialect, plan, order, lower, upper))
        if (upper !== undefined && rows.length === 0) throw stalled(`partition ${at as string}`)
        if (rows.length > 0) yield emit(rows)
        if (upper === undefined) break
        lower = { value: upper.value, inclusive: false }
        lowerAt = at
      }
      // A non-incremental read is a full read: rows NULL in the partition column come last.
      // A NULL cursor value is no position to resume from: those rows are never paged.
      if (rp.cursorField === undefined) {
        const rows = await run(leadingNullQuery(conn, dialect, plan, order))
        if (rows.length > 0) yield emit(rows)
      }
    } catch (err) {
      threw = true
      if (isStatementTimeout(err))
        throw new SqlSourceReadError(
          `source: a statement of "${stream.name}" ran past statementTimeoutMs ${String(timeoutMs)} and was cancelled (statement timeout: ${(err as Error).message})`,
          { cause: err },
        )
      throw err
    } finally {
      // An abandoned read (the consumer stopped early) ends here too.
      if (threw)
        await session.release().catch((e: unknown) =>
          ctx.logger.warn('sql source: releasing the read session failed', {
            message: (e as Error).message,
          }),
        )
      else await session.release()
    }
  }

  /**
   * The NULL probe: rows NULL in the cursor column go to the rejects file
   * (`{ stream, reason, raw }`). Under `onError: 'fail'` (the default) the read then fails; under
   * `'reject'` it warns and reads on without them. More than `maxRejects` fails it either way.
   */
  private async probeNullCursor(conn: Db, rp: ReadPlan, streamId: string): Promise<void> {
    const { config, ctx, dialect, plan } = this
    const field = rp.cursorField as string
    const maxRejects = config.maxRejects ?? DEFAULT_MAX_REJECTS
    // One row past the limit is enough to know the limit is exceeded.
    const { rows } = await conn.executeQuery<Row>(
      leadingNullQuery(conn, dialect, plan, rp.order, maxRejects + 1),
    )
    if (rows.length === 0) return
    const reason = `NULL in cursor column "${field}"`
    const writer = new RejectsWriter(ctx.workDir, ctx.runId, streamId)
    try {
      for (const raw of rows)
        await writer.write({ stream: streamId, reason, raw: raw as JsonObject })
    } finally {
      await writer.close()
    }
    const over = rows.length > maxRejects
    const count = over ? `more than ${String(maxRejects)}` : String(rows.length)
    const noun = rows.length === 1 ? 'row' : 'rows'
    if (over || (config.onError ?? 'fail') === 'fail')
      throw new SqlSourceReadError(
        `source: "${streamId}" has ${count} ${noun} with ${reason} (written to ${writer.path}); ${
          over
            ? `that exceeds maxRejects ${String(maxRejects)}`
            : 'a NULL is no keyset position: fix them at the source, or set onError: reject to read on without them'
        }`,
      )
    ctx.logger.warn(`sql source: ${String(rows.length)} ${noun} with ${reason} set aside`, {
      stream: streamId,
      column: field,
      count: rows.length,
      path: writer.path,
    })
  }

  /** Builds one read's batches: keys at extraction, global ordinals, last-row cursors. */
  private batcher(rp: ReadPlan, streamId: string): (rows: Row[]) => SourceBatch {
    const { ctx } = this
    const keys = new KeyComputer(rp.key, streamId)
    const field = rp.cursorField
    let ordinal = 0
    let seq = 0
    return (rows) => {
      const batchId = newBatchId()
      let last: string | number | undefined
      const envelopes: RowEnvelope[] = rows.map((row) => {
        const payload = row as JsonObject
        let partition = ''
        if (field !== undefined) {
          const cv = payload[field]
          if (typeof cv !== 'string' && typeof cv !== 'number')
            throw new SqlSourceReadError(
              `source: row ${String(ordinal)} of "${streamId}" has ${cv === null ? 'NULL' : `a ${typeof cv} value`} in cursor column "${field}"; a keyset cursor must be a string or a number`,
            )
          partition = String(cv)
          last = cv
        }
        return {
          payload,
          meta: {
            idempotencyKey: keys.keyFor(payload, partition),
            sourceId: ctx.sourceId,
            streamId,
            runId: ctx.runId,
            batchId,
            ordinal: ordinal++,
            extractedAt: ctx.now().toISOString(),
          },
        }
      })
      const cursor: Cursor = last === undefined ? NO_CURSOR : { kind: 'keyset', value: last }
      return { batchId, seq: seq++, streamId, rows: envelopes, cursor }
    }
  }

  async close(): Promise<void> {
    await this.db.destroy()
  }
}

/** The read's own connection and how to give it back. */
export interface ReadSession {
  conn: Db
  /** Rolls the transaction back (nothing was written) and returns the connection to the pool. */
  release(): Promise<void>
}

/**
 * One dedicated connection in a read-only, repeatable-read transaction (one consistent snapshot
 * for every page of the read) with the statement timeout set before any page is read. The
 * database itself refuses a write through it.
 */
export async function openReadSession(
  db: Db,
  dialect: SqlDialect,
  statementTimeoutMs: number,
): Promise<ReadSession> {
  if (!Number.isSafeInteger(statementTimeoutMs) || statementTimeoutMs < 1)
    throw new SqlSourceConfigError(
      `source: statementTimeoutMs must be a positive integer (got ${String(statementTimeoutMs)})`,
    )
  // Kysely lends a connection only for the span of a callback: hold the callback open until
  // the read releases it.
  let finish = (): void => undefined
  const finished = new Promise<void>((resolve) => {
    finish = resolve
  })
  let held: Promise<void> = Promise.resolve()
  const conn = await new Promise<Db>((resolve, reject) => {
    held = db.connection().execute(async (c) => {
      resolve(c)
      await finished
    })
    held.catch(reject) // the connection could not be acquired
  })
  const giveBack = async (): Promise<void> => {
    finish()
    await held
  }
  const setup =
    dialect.id === 'postgres'
      ? [
          'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY',
          `SET LOCAL statement_timeout = ${String(statementTimeoutMs)}`,
        ]
      : [
          `SET SESSION max_execution_time = ${String(statementTimeoutMs)}`,
          'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ',
          'START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY',
        ]
  // SET SESSION outlives the transaction on mysql: reset it before the connection returns to
  // the pool, or the next borrower inherits this read's timeout.
  const reset = dialect.id === 'postgres' ? [] : ['SET SESSION max_execution_time = DEFAULT']
  try {
    for (const statement of setup) await sql.raw(statement).execute(conn)
  } catch (err) {
    // The setup error is the one reported; the rollback only cleans up after it.
    await sql
      .raw('ROLLBACK')
      .execute(conn)
      .catch(() => undefined)
    for (const statement of reset)
      await sql
        .raw(statement)
        .execute(conn)
        .catch(() => undefined)
    await giveBack()
    throw err
  }
  return {
    conn,
    release: async () => {
      try {
        await sql.raw('ROLLBACK').execute(conn)
        for (const statement of reset) await sql.raw(statement).execute(conn)
      } finally {
        await giveBack()
      }
    },
  }
}

/** The database cancelled a statement at the session's timeout (pg 57014, mysql 3024). */
function isStatementTimeout(err: unknown): boolean {
  const e = err as { code?: unknown; errno?: unknown } | null
  if (typeof e !== 'object' || e === null) return false
  return e.code === '57014' || e.errno === 3024 || e.code === 'ER_QUERY_TIMEOUT'
}

/** pg types without a btree ordering: never put in ORDER BY or compared. */
const PG_UNORDERABLE = new Set([
  'json',
  'xml',
  'point',
  'line',
  'lseg',
  'box',
  'path',
  'polygon',
  'circle',
])

function orderable(dialect: SqlDialect, dataType: string): boolean {
  return dialect.id !== 'postgres' || !PG_UNORDERABLE.has(dataType.toLowerCase())
}

const ISO_UTC = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?)Z$/
const MYSQL_BINARY = new Set([
  'binary',
  'varbinary',
  'tinyblob',
  'blob',
  'mediumblob',
  'longblob',
  'bit',
])

const APPROXIMATE = new Set(['real', 'double precision', 'float4', 'float8', 'float', 'double'])

/** A float type: its values do not survive a bind back into a comparison. */
function approximate(dataType: string): boolean {
  return APPROXIMATE.has(dataType.toLowerCase())
}

const MYSQL_INTEGER = new Set(['tinyint', 'smallint', 'mediumint', 'int', 'integer', 'bigint'])

/**
 * A normalized row value bound back against its column, so the comparison is exact:
 * - bytes travel as base64 in payloads and go back as bytes (pg bytea, mysql binary types);
 * - mysql compares a string or double parameter with a numeric column as a double, so an
 *   integer above 2^53 (a string after normalization) binds as a BigInt and a DECIMAL as
 *   `CAST(? AS DECIMAL(p,s))`; pg infers the column's own type for a parameter;
 * - a mysql DATETIME/TIMESTAMP takes `YYYY-MM-DD HH:MM:SS.ffffff` (it reads the ISO `Z` form
 *   only with a truncation warning; the session runs at UTC, so the instant is the same).
 * The emitted cursor keeps the normalized form: only the bound parameter changes.
 */
function bindValue(
  dialect: SqlDialect,
  column: TableInfo['columns'][number] | undefined,
  value: unknown,
): unknown {
  if (column === undefined || value === null || value === undefined) return value
  const type = column.dataType.toLowerCase()
  if (dialect.id === 'postgres')
    return type === 'bytea' && typeof value === 'string' ? Buffer.from(value, 'base64') : value
  if (MYSQL_INTEGER.has(type) && (typeof value === 'number' || typeof value === 'string'))
    return /^-?\d+$/.test(String(value)) ? BigInt(value) : value
  if (type === 'decimal' && column.precision !== null && column.scale !== null)
    return sql`CAST(${value} AS DECIMAL(${sql.raw(String(column.precision))}, ${sql.raw(String(column.scale))}))`
  if (typeof value !== 'string') return value
  if (MYSQL_BINARY.has(type)) return Buffer.from(value, 'base64')
  if (type === 'datetime' || type === 'timestamp') {
    const m = ISO_UTC.exec(value)
    return m === null ? value : `${m[1] as string} ${m[2] as string}`
  }
  return value
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/
const TIMESTAMP_TEXT =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}(?::?\d{2})?)?$/

/** A date/timestamp string as epoch milliseconds (sub-ms digits dropped; zoneless = UTC). */
function msOf(v: string): number {
  if (DATE_ONLY.test(v)) return Date.parse(`${v}T00:00:00Z`)
  if (!TIMESTAMP_TEXT.test(v)) return Number.NaN
  const text = v.replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1')
  return Date.parse(/(?:Z|[+-]\d{2}(?::?\d{2})?)$/.test(text) ? text : `${text}Z`)
}

function formatTemporal(ms: number, temporal: 'date' | 'timestamp'): string {
  const iso = new Date(ms).toISOString()
  return temporal === 'date' ? iso.slice(0, 10) : iso
}

/**
 * Where a read starts (inclusive), or undefined for a full read: the resumed cursor value, less
 * the configured overlap when the cursor column holds dates or timestamps (an overlap on any
 * other column has no meaning and is ignored), and no earlier than `incremental.start`, which
 * requires such a column. A query's cursor column is not introspected: its values' shape decides.
 */
function startOf(
  cursor: Cursor | undefined,
  rp: ReadPlan,
  config: SqlSourceConfig,
): string | number | undefined {
  const field = rp.cursorField
  const inc = config.incremental
  let from: string | number | undefined
  if (cursor !== undefined && cursor.kind !== 'none') {
    const { value } = cursor
    if (cursor.kind !== 'keyset' || (typeof value !== 'string' && typeof value !== 'number'))
      throw new SqlSourceConfigError(
        `source: cannot resume from a ${cursor.kind} cursor; a sql source resumes from its own keyset cursor`,
      )
    if (field === undefined)
      throw new SqlSourceConfigError(
        'source: this stream has no cursor column, so it cannot resume from a cursor',
      )
    from = value
    const temporal = rp.kindKnown
      ? rp.temporal
      : typeof value === 'string'
        ? shapeOf(value)
        : undefined
    const overlapMs =
      inc?.overlap !== undefined
        ? parseOverlap(inc.overlap)
        : inc?.overlapDays !== undefined
          ? inc.overlapDays * 86_400_000
          : 0
    if (temporal !== undefined && overlapMs > 0 && typeof value === 'string') {
      const ms = msOf(value)
      if (!Number.isNaN(ms)) from = formatTemporal(ms - overlapMs, temporal)
    }
  }
  if (inc?.start !== undefined) {
    if (field === undefined)
      throw new SqlSourceConfigError('source: incremental.start needs a cursor column')
    const temporal = rp.kindKnown ? rp.temporal : shapeOf(inc.start)
    if (temporal === undefined)
      throw new SqlSourceConfigError(
        `source: incremental.start needs a date or timestamp cursor column; "${field}" is not one`,
      )
    const ms = msOf(inc.start)
    if (Number.isNaN(ms))
      throw new SqlSourceConfigError(
        `source: incremental.start "${inc.start}" is not a date or timestamp`,
      )
    // A query's cursor column is not introspected: a numeric resumed cursor says it is not a
    // date column, and a date start in its place would be compared as a number (mysql reads
    // zero rows without an error).
    if (config.query !== undefined && typeof from === 'number')
      throw new SqlSourceConfigError(
        `source: incremental.start "${inc.start}" is a date, but the resumed cursor on "${field}" is a number; a date start needs a date or timestamp cursor column`,
      )
    const start = formatTemporal(ms, temporal)
    if (from === undefined || typeof from === 'number' || ms > msOf(from)) from = start
  }
  return from
}

function shapeOf(v: string): 'date' | 'timestamp' | undefined {
  if (DATE_ONLY.test(v)) return 'date'
  return TIMESTAMP_TEXT.test(v) ? 'timestamp' : undefined
}

/** The payload schema: one property per selected column (in `columns` order), null when nullable. */
function schemaOf(info: TableInfo, columns: string[] | undefined): JsonSchema {
  const byName = new Map(info.columns.map((c) => [c.name, c]))
  const names = columns ?? info.columns.map((c) => c.name)
  const properties: Record<string, JsonSchema> = {}
  for (const name of names) {
    const col = byName.get(name)
    if (col === undefined) continue
    const prop = columnSchemaOf(col.kind) as { type: string | string[] }
    properties[name] = col.nullable
      ? { ...prop, type: [...(Array.isArray(prop.type) ? prop.type : [prop.type]), 'null'] }
      : prop
  }
  return { type: 'object', properties }
}

function sourceModuleOf(
  dialect: SqlDialect,
  manifest: ConnectorManifest,
): SourceEngineModule<SqlSourceConfig> {
  return { manifest, create: (config, ctx) => new SqlSource(dialect, config, ctx) }
}

export const postgresSourceEngine = sourceModuleOf(postgresDialect, postgresSourceManifest)
export const mysqlSourceEngine = sourceModuleOf(mysqlDialect, mysqlSourceManifest)
