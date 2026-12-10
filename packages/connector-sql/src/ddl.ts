import {
  columnKindOf,
  DestinationConfigError,
  KEY_COLUMN,
  sha256Hex,
  type ColumnKind,
  type JsonSchema,
  type SchemaDiff,
  type WriteDisposition,
} from '@portara-io/core'

import type { SqlDialect } from './dialect.js'

export interface TableRef {
  schema?: string
  table: string
}

/** Split `public.tx` into schema + table; a bare `tx` has no schema. */
export function parseTable(name: string): TableRef {
  if (name.split('.').length > 2)
    throw new DestinationConfigError(`invalid table name "${name}": at most one schema qualifier`)
  const dot = name.lastIndexOf('.')
  if (dot === -1) {
    if (name === '') throw new DestinationConfigError('table name is empty')
    return { table: name }
  }
  const schema = name.slice(0, dot)
  const table = name.slice(dot + 1)
  if (schema === '' || table === '')
    throw new DestinationConfigError(`invalid table name "${name}"`)
  return { schema, table }
}

export interface ExistingColumn {
  name: string
  dataType: string
}

const LADDER: Partial<Record<ColumnKind, number>> = { integer: 0, number: 1, string: 2 }

const MERGE_SUFFIX = '_portara_merge_key'

/**
 * `<table>_portara_merge_key`, kept inside the dialect's identifier limit. A long table
 * name is shortened and tagged with a hash of the full name: Postgres would otherwise
 * truncate silently, so two long, similar table names could fight over one index name.
 */
export function mergeIndexName(table: string, limit: number): string {
  const plain = `${table}${MERGE_SUFFIX}`
  if (Buffer.byteLength(plain) <= limit) return plain
  const tail = `_${sha256Hex(plain).slice(0, 8)}${MERGE_SUFFIX}`
  const room = limit - Buffer.byteLength(tail)
  let head = ''
  for (const ch of table) {
    if (Buffer.byteLength(head + ch) > room) break
    head += ch
  }
  return `${head}${tail}`
}

function qualified(dialect: SqlDialect, ref: TableRef): string {
  const t = dialect.quote(ref.table)
  return ref.schema === undefined ? t : `${dialect.quote(ref.schema)}.${t}`
}

/** Pure DDL planner: the exact statements `prepare()` executes, never a DROP. */
export function renderDiff(opts: {
  dialect: SqlDialect
  ref: TableRef
  schema: JsonSchema
  disposition: WriteDisposition
  existing?: ExistingColumn[]
  /** Column sets of unique indexes/constraints on the table (the PK counts); undefined = unknown. */
  existingUniqueIndexes?: string[][]
}): SchemaDiff {
  const { dialect, ref, disposition, existing, existingUniqueIndexes } = opts
  const q = dialect.quote
  const target = qualified(dialect, ref)
  const props = ((opts.schema as { properties?: Record<string, JsonSchema> }).properties ??
    {}) as Record<string, JsonSchema>
  const columns = Object.entries(props)
    .filter(([name]) => name !== KEY_COLUMN)
    .map(([name, prop]) => ({ name, kind: columnKindOf(prop) }))
  const mergeKeys =
    disposition.mode === 'merge' ? disposition.keys.filter((k) => k !== KEY_COLUMN) : []
  const indexStatement = `CREATE UNIQUE INDEX ${q(
    mergeIndexName(ref.table, dialect.maxIdentifier),
  )} ON ${target} (${mergeKeys.map(q).join(', ')})`
  const diff: SchemaDiff = {
    createTable: false,
    addColumns: [],
    alterColumns: [],
    extraColumns: [],
    statements: [],
  }

  if (existing === undefined) {
    const keyType = dialect.id === 'mysql' ? 'varchar(255)' : 'text'
    const defs = [`${q(KEY_COLUMN)} ${keyType} PRIMARY KEY`]
    for (const c of columns) {
      const type = dialect.columnType(c.kind, { indexable: mergeKeys.includes(c.name) })
      defs.push(`${q(c.name)} ${type}`)
    }
    diff.createTable = true
    diff.statements.push(`CREATE TABLE ${target} (${defs.join(', ')})`)
    if (mergeKeys.length > 0) diff.statements.push(indexStatement)
    return diff
  }

  if (mergeKeys.length > 0 && existingUniqueIndexes === undefined)
    throw new DestinationConfigError(
      'merge on an existing table needs its unique indexes (existingUniqueIndexes) to be supplied',
    )
  // Statement order follows schema column order, then the merge index last.
  const have = new Map(existing.map((e) => [e.name, e]))
  const alterTo = (name: string, toType: string): string =>
    dialect.id === 'postgres'
      ? `ALTER TABLE ${target} ALTER COLUMN ${q(name)} TYPE ${toType} USING ${q(name)}::${toType}`
      : `ALTER TABLE ${target} MODIFY ${q(name)} ${toType}`
  for (const c of columns) {
    const type = dialect.columnType(c.kind, { indexable: mergeKeys.includes(c.name) })
    const cur = have.get(c.name)
    if (cur === undefined) {
      diff.addColumns.push({ name: c.name, type })
      diff.statements.push(`ALTER TABLE ${target} ADD COLUMN ${q(c.name)} ${type}`)
      continue
    }
    // cur.dataType is information_schema data_type (long names such as "double precision").
    const curKind = dialect.kindOf(cur.dataType) ?? 'string'
    if (curKind === c.kind) {
      // Same kind, but a merge key has to be indexable. MySQL refuses an unbounded text
      // column in a key (error 1170), and a table Portara creates uses the bounded type
      // for exactly this reason, so an existing column is narrowed to match. This is the
      // one narrowing the planner makes; it fails closed if a value does not fit.
      if (
        c.kind === 'string' &&
        mergeKeys.includes(c.name) &&
        !dialect.indexableType(cur.dataType)
      ) {
        diff.alterColumns.push({ name: c.name, from: cur.dataType, to: type })
        diff.statements.push(alterTo(c.name, type))
      }
      continue
    }
    if (curKind === 'json' || c.kind === 'json')
      throw new DestinationConfigError(
        `column ${c.name}: table has ${cur.dataType}, stream has ${c.kind}; fix with a transform`,
      )
    const curRank = LADDER[curKind]
    const newRank = LADDER[c.kind]
    let to: ColumnKind | undefined
    if (curRank !== undefined && newRank !== undefined) {
      if (newRank > curRank) to = c.kind
    } else if (curKind !== 'string') {
      to = 'string' // timestamp/boolean vs a different kind: widen to string
    }
    if (to === undefined) continue
    const toType = dialect.columnType(to, { indexable: mergeKeys.includes(c.name) })
    diff.alterColumns.push({ name: c.name, from: cur.dataType, to: toType })
    diff.statements.push(alterTo(c.name, toType))
  }
  if (mergeKeys.length > 0) {
    const want = new Set(mergeKeys)
    const covered = (existingUniqueIndexes ?? []).some(
      (cols) => cols.length === want.size && cols.every((c) => want.has(c)),
    )
    if (!covered) diff.statements.push(indexStatement)
  }
  const wanted = new Set(columns.map((c) => c.name))
  diff.extraColumns = existing.map((e) => e.name).filter((n) => n !== KEY_COLUMN && !wanted.has(n))
  return diff
}
