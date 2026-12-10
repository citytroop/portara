import type { ColumnKind } from '@portara-io/core'

import { sql } from 'kysely'

import type { Db } from './connect.js'
import type { ExistingColumn } from './ddl.js'
import type { SqlDialect } from './dialect.js'

export interface TableColumn extends ExistingColumn {
  nullable: boolean
  /** numeric/DECIMAL precision and scale; null for other types. */
  precision: number | null
  scale: number | null
}

export interface TableInfo {
  columns: {
    name: string
    dataType: string
    kind: ColumnKind
    nullable: boolean
    precision: number | null
    scale: number | null
  }[]
  /** In key ordinal order; [] when none. */
  primaryKey: string[]
}

/**
 * A table's columns in ordinal order; [] when the table does not exist. `schema` is the postgres
 * schema (default: `current_schema()`) or the mysql database (default: the DSN's `database()`).
 * Shared by the destination's diff and the source's discover.
 */
export async function tableColumns(
  db: Db,
  dialect: SqlDialect,
  schema: string | undefined,
  table: string,
): Promise<TableColumn[]> {
  const s = schema ?? null
  const rows =
    dialect.id === 'postgres'
      ? await sql<{
          name: string
          dataType: string
          nullable: string
          precision: unknown
          scale: unknown
        }>`
          select column_name as name, data_type as "dataType", is_nullable as nullable,
            numeric_precision as "precision", numeric_scale as scale
          from information_schema.columns
          where table_schema = coalesce(${s}::text, current_schema()) and table_name = ${table}
          order by ordinal_position`.execute(db)
      : await sql<{
          name: string
          dataType: string
          nullable: string
          precision: unknown
          scale: unknown
        }>`
          select column_name as name, data_type as dataType, is_nullable as nullable,
            numeric_precision as \`precision\`, numeric_scale as scale
          from information_schema.columns
          where table_schema = coalesce(${s}, database()) and table_name = ${table}
          order by ordinal_position`.execute(db)
  return rows.rows.map((r) => ({
    name: r.name,
    dataType: r.dataType,
    nullable: r.nullable === 'YES',
    precision: r.precision === null ? null : Number(r.precision),
    scale: r.scale === null ? null : Number(r.scale),
  }))
}

/** Primary-key column names in key order; [] when the table has none. */
async function primaryKeyOf(
  db: Db,
  dialect: SqlDialect,
  schema: string | undefined,
  table: string,
): Promise<string[]> {
  const s = schema ?? null
  // pg_index rather than information_schema.key_column_usage: the latter hides keys of tables
  // the reading role does not own, and a source role is typically read-only.
  const rows =
    dialect.id === 'postgres'
      ? await sql<{ name: string }>`
          select a.attname as name
          from pg_index x
          join pg_class c on c.oid = x.indrelid
          join pg_namespace n on n.oid = c.relnamespace
          cross join lateral unnest(x.indkey::int2[]) with ordinality as k(attnum, ord)
          join pg_attribute a on a.attrelid = c.oid and a.attnum = k.attnum
          where x.indisprimary and c.relname = ${table}
            and n.nspname = coalesce(${s}::text, current_schema())
          order by k.ord`.execute(db)
      : await sql<{ name: string }>`
          select column_name as name
          from information_schema.key_column_usage
          where constraint_name = 'PRIMARY' and table_schema = coalesce(${s}, database())
            and table_name = ${table}
          order by ordinal_position`.execute(db)
  return rows.rows.map((r) => r.name)
}

/**
 * Columns (with their kinds; an unknown type reads as a string) and primary key of a table.
 * A missing table has no columns: the caller decides how to fail.
 */
export async function introspectTable(
  db: Db,
  dialect: SqlDialect,
  schema: string | undefined,
  table: string,
): Promise<TableInfo> {
  const columns = await tableColumns(db, dialect, schema, table)
  if (columns.length === 0) return { columns: [], primaryKey: [] }
  return {
    columns: columns.map((c) => ({ ...c, kind: dialect.kindOf(c.dataType) ?? 'string' })),
    primaryKey: await primaryKeyOf(db, dialect, schema, table),
  }
}
