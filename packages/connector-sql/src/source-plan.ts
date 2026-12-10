import { sql, type CompiledQuery, type RawBuilder } from 'kysely'

import type { Db } from './connect.js'
import type { SqlDialect } from './dialect.js'

/** The `source:` block of a postgres/mysql source (see `sourceConfigSchema` in manifest.ts). */
export interface SqlSourceConfig {
  connection: string
  schema?: string
  table?: string
  query?: string
  stream?: string
  columns?: string[]
  cursorField?: string
  orderBy?: string[]
  batchSize?: number // default 1000
  statementTimeoutMs?: number // default 300000
  onError?: 'fail' | 'reject' // default 'fail'
  maxRejects?: number // default 100
  incremental?: { cursorField?: string; overlap?: string; overlapDays?: number; start?: string }
  key?: { strategy?: 'natural' | 'content-hash'; fields?: string[] }
}

/**
 * The source configuration cannot be read as written (exit 3). Named
 * `ConfigError`, like the rest and file engines' config errors, because the CLI
 * classifies engine errors by `name`.
 */
export class SqlSourceConfigError extends Error {
  override name = 'ConfigError'
}

/**
 * The read failed against a valid configuration (NULL cursor rows, a timeout, ...):
 * exit 1, `--json` keyword `extraction`.
 */
export class SqlSourceReadError extends Error {
  override name = 'SqlSourceReadError'
}

export interface SourcePlan {
  /** NDJSON streamId: `stream`, else the table name verbatim (qualifier included). */
  stream: string
  kind: 'table' | 'query'
  /** Table sources: the qualifier from `schema` or from `table` (`public.customers`). */
  schema: string | undefined
  /** Table sources: the unqualified table name. */
  table: string | undefined
  /** Query sources: the SELECT, trailing semicolons removed. */
  query: string | undefined
  columns: string[] | undefined
  /** `cursorField ?? incremental.cursorField`. */
  declaredCursorField: string | undefined
  /** Query sources only; [] for tables (their tie-break is the primary key). */
  orderBy: string[]
}

/** Shape-check a source config without touching the database. */
export function planSource(config: SqlSourceConfig): SourcePlan {
  const { table, query } = config
  if (table !== undefined && query !== undefined)
    throw new SqlSourceConfigError('source: give `table` or `query`, not both')
  if (table === undefined && query === undefined)
    throw new SqlSourceConfigError('source: give `table` or `query`')
  if (config.columns?.length === 0)
    throw new SqlSourceConfigError('source: `columns` must name at least one column')
  if (table !== undefined && (config.orderBy?.length ?? 0) > 0)
    throw new SqlSourceConfigError(
      'source: orderBy is only for query sources; a table is ordered by its cursor column and primary key',
    )
  const declaredCursorField = config.cursorField ?? config.incremental?.cursorField
  const columns = config.columns

  if (query !== undefined) {
    if (config.stream === undefined)
      throw new SqlSourceConfigError('source: a `query` source needs a `stream` name')
    const orderBy = config.orderBy ?? []
    if (declaredCursorField === undefined && orderBy.length === 0)
      throw new SqlSourceConfigError(
        'source: a `query` source needs `cursorField` or `orderBy` for a stable read order',
      )
    const body = query.replace(/[\s;]+$/, '')
    if (body.trim() === '') throw new SqlSourceConfigError('source: `query` is empty')
    return {
      stream: config.stream,
      kind: 'query',
      schema: undefined,
      table: undefined,
      query: body,
      columns,
      declaredCursorField,
      orderBy,
    }
  }

  const name = table as string
  const parts = name.split('.')
  if (parts.length > 2 || parts.some((p) => p === ''))
    throw new SqlSourceConfigError(`source: invalid table name "${name}"`)
  const [qualifier, bare] = parts.length === 2 ? parts : [undefined, parts[0]]
  if (qualifier !== undefined && config.schema !== undefined && qualifier !== config.schema)
    throw new SqlSourceConfigError(
      `source: table "${name}" is qualified with a schema other than schema: ${config.schema}`,
    )
  return {
    stream: config.stream ?? name,
    kind: 'table',
    schema: qualifier ?? config.schema,
    table: bare,
    query: undefined,
    columns,
    declaredCursorField,
    orderBy: [],
  }
}

/** Where the next page starts: after `values` (exclusive), or at a resumed cursor (inclusive). */
export interface PageBoundary {
  /** Bound as given: the dialect's binding of each order column's value (see source.ts). */
  values: unknown[]
  inclusive: boolean
}

/** The order a read pages in, resolved against the database. */
export interface ResolvedOrder {
  schema: string | undefined
  /** The cursor column (or partition column) first, then the tie-breakers. */
  orderColumns: string[]
  /** The leading column may hold NULLs: a first page without a boundary filters them out. */
  leadingNullable?: boolean
}

type Id = (name: string) => RawBuilder<unknown>

/** The SELECT list and FROM clause every source query shares. */
function sourceOf(
  dialect: SqlDialect,
  plan: SourcePlan,
  resolved: ResolvedOrder,
): { id: Id; select: RawBuilder<unknown>; from: RawBuilder<unknown> } {
  const id: Id = (name) => sql.raw(dialect.quote(name))
  if (resolved.orderColumns.length === 0) throw new Error('sql source: no order columns')
  const select = plan.columns === undefined ? sql.raw('*') : sql.join(plan.columns.map(id))
  const from =
    plan.kind === 'query'
      ? sql`(${sql.raw(plan.query as string)}) AS ${id('sub')}`
      : resolved.schema === undefined
        ? id(plan.table as string)
        : sql`${id(resolved.schema)}.${id(plan.table as string)}`
  return { id, select, from }
}

/**
 * One keyset page. `orderColumns` is the cursor column first, then the tie-breakers (primary-key
 * remainder or `orderBy`). An exclusive boundary carries one value per order column and compares
 * the whole tuple; an inclusive one (resume) carries the cursor value alone and compiles to
 * `cursor >= v`, re-reading the whole boundary partition. Identifiers go through `dialect.quote`,
 * values are bound. The tuple comparison is exact only when the order columns are a unique key
 * (a table's cursor column + primary key); any other order pages by partition (below).
 */
export function pageQuery(
  db: Db,
  dialect: SqlDialect,
  plan: SourcePlan,
  resolved: ResolvedOrder,
  boundary: PageBoundary | undefined,
  limit: number,
): CompiledQuery {
  const { id, select, from } = sourceOf(dialect, plan, resolved)
  const { orderColumns } = resolved

  let where = sql``
  if (boundary !== undefined) {
    const arity = boundary.inclusive ? 1 : orderColumns.length
    if (boundary.values.length !== arity)
      throw new Error(
        `pageQuery: boundary has ${String(boundary.values.length)} values, expected ${String(arity)}`,
      )
    const [first] = boundary.values
    if (boundary.inclusive) where = sql` WHERE ${id(orderColumns[0] as string)} >= ${first}`
    else if (arity === 1) where = sql` WHERE ${id(orderColumns[0] as string)} > ${first}`
    else where = sql` WHERE (${sql.join(orderColumns.map(id))}) > (${sql.join(boundary.values)})`
  } else if (resolved.leadingNullable === true)
    where = sql` WHERE ${id(orderColumns[0] as string)} IS NOT NULL`

  return sql`SELECT ${select} FROM ${from}${where} ORDER BY ${sql.join(orderColumns.map(id))} LIMIT ${limit}`.compile(
    db,
  )
}

/** A lower bound on the leading order column: `> value`, or `>= value` when inclusive. */
export interface LeadingBound {
  value: unknown
  inclusive: boolean
}

function leadingWhere(
  id: Id,
  column: string,
  lower: LeadingBound | undefined,
): RawBuilder<unknown> {
  const c = id(column)
  if (lower === undefined) return sql`${c} IS NOT NULL`
  return lower.inclusive ? sql`${c} >= ${lower.value}` : sql`${c} > ${lower.value}`
}

/*
 * Partition paging, for an order that is not a unique key (a query, a table without a primary
 * key). A tuple boundary would drop the rows tied with a page's last row; instead each page is a
 * range of whole partitions of the leading column: `nthLeadingQuery` finds the leading value at
 * row `limit` past the lower bound, and `partitionRangeQuery` reads everything up to and
 * including that value. Equality is the database's (collations, numeric scale), never the
 * engine's. A page may hold more than `limit` rows when a partition is large.
 */

/** The leading column's value at row `n` (1-based) past `lower`; no row when fewer remain. */
export function nthLeadingQuery(
  db: Db,
  dialect: SqlDialect,
  plan: SourcePlan,
  resolved: ResolvedOrder,
  lower: LeadingBound | undefined,
  n: number,
): CompiledQuery {
  const { id, from } = sourceOf(dialect, plan, resolved)
  const column = resolved.orderColumns[0] as string
  return sql`SELECT ${id(column)} FROM ${from} WHERE ${leadingWhere(id, column, lower)} ORDER BY ${id(column)} LIMIT 1 OFFSET ${n - 1}`.compile(
    db,
  )
}

/** The rows past `lower` whose leading value is at most `upper` (unbounded when undefined). */
export function partitionRangeQuery(
  db: Db,
  dialect: SqlDialect,
  plan: SourcePlan,
  resolved: ResolvedOrder,
  lower: LeadingBound | undefined,
  upper: { value: unknown } | undefined,
): CompiledQuery {
  const { id, select, from } = sourceOf(dialect, plan, resolved)
  const column = resolved.orderColumns[0] as string
  const below = upper === undefined ? sql`` : sql` AND ${id(column)} <= ${upper.value}`
  return sql`SELECT ${select} FROM ${from} WHERE ${leadingWhere(id, column, lower)}${below} ORDER BY ${sql.join(resolved.orderColumns.map(id))}`.compile(
    db,
  )
}

/**
 * The rows whose leading value is NULL, in the order of the remaining columns (at most `limit`).
 * On a cursor column this is the NULL probe: keyset comparisons never match these rows.
 */
export function leadingNullQuery(
  db: Db,
  dialect: SqlDialect,
  plan: SourcePlan,
  resolved: ResolvedOrder,
  limit?: number,
): CompiledQuery {
  const { id, select, from } = sourceOf(dialect, plan, resolved)
  const [column, ...rest] = resolved.orderColumns as [string, ...string[]]
  const order = rest.length === 0 ? sql`` : sql` ORDER BY ${sql.join(rest.map(id))}`
  const cap = limit === undefined ? sql`` : sql` LIMIT ${limit}`
  return sql`SELECT ${select} FROM ${from} WHERE ${id(column)} IS NULL${order}${cap}`.compile(db)
}

const UNIT_MS = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const

/** `'1h'`, `'30m'`, `'2d'`, `'500ms'` → milliseconds (the manifest's duration pattern). */
export function parseOverlap(v: string): number {
  const m = /^([0-9]+)(ms|s|m|h|d)$/.exec(v)
  if (m === null)
    throw new SqlSourceConfigError(
      `source: overlap "${v}" is not a duration like 30m, 1h or 2d (units ms, s, m, h, d)`,
    )
  return Number(m[1]) * UNIT_MS[m[2] as keyof typeof UNIT_MS]
}
