import type {
  JsonObject,
  JsonPrimitive,
  JsonValue,
  RowEnvelope,
  RowFailure,
  TransformResult,
} from '@portara-io/core'

import { parse } from 'csv-parse/sync'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import type { CompileOptions, CompiledStep } from '../types.js'

import { setOwn } from '../own.js'
import { terminalFailure } from './failure.js'

type Table = Map<string, JsonPrimitive>

async function loadFile(
  file: string,
  columns: { key: string; value: string } | undefined,
  opts: CompileOptions,
): Promise<Table> {
  let text: string
  try {
    text = await readFile(resolve(opts.baseDir, file), 'utf8')
  } catch {
    throw new Error(`lookup file "${file}" cannot be read`)
  }
  let header: string[] = []
  const records = parse(text, {
    bom: true,
    columns: (h: string[]) => {
      header = h
      return h
    },
    skip_empty_lines: true,
    trim: true,
    info: true,
  }) as { record: Record<string, string>; info: { lines: number } }[]

  let keyCol: string
  let valueCol: string
  if (columns) {
    for (const name of [columns.key, columns.value]) {
      if (!header.includes(name)) throw new Error(`lookup file "${file}" has no column "${name}"`)
    }
    keyCol = columns.key
    valueCol = columns.value
  } else {
    if (header.length !== 2) {
      throw new Error(
        `lookup file "${file}" must have exactly two columns without \`columns\` (found ${header.length})`,
      )
    }
    keyCol = header[0] as string
    valueCol = header[1] as string
  }

  const table: Table = new Map()
  for (const { record, info } of records) {
    const key = record[keyCol] ?? ''
    if (table.has(key)) {
      throw new Error(`lookup file "${file}": duplicate key "${key}" at line ${info.lines}`)
    }
    table.set(key, record[valueCol] ?? '')
  }
  return table
}

export async function buildLookupStep(
  id: string,
  params: JsonObject,
  opts: CompileOptions,
): Promise<CompiledStep> {
  const field = params['field'] as string
  const target = (params['into'] as string | undefined) ?? field
  const onMiss = (params['onMiss'] as 'keep' | 'null' | 'fail' | undefined) ?? 'keep'
  const hasDefault = 'default' in params
  const dflt = params['default'] as JsonPrimitive | undefined

  const table: Table =
    typeof params['file'] === 'string'
      ? await loadFile(
          params['file'],
          params['columns'] as { key: string; value: string } | undefined,
          opts,
        )
      : new Map(Object.entries((params['table'] ?? {}) as Record<string, JsonPrimitive>))

  /** `row` with `target` set, assigned as an own property (as map/derive do). */
  function withTarget(row: RowEnvelope, value: JsonValue): RowEnvelope {
    const payload = { ...row.payload }
    setOwn(payload, target, value)
    return { ...row, payload }
  }

  function lookupRow(row: RowEnvelope): RowEnvelope | RowFailure {
    // Own properties only: `row.payload[field]` would answer for an inherited name
    // such as `constructor`, treating a field the record does not have as present.
    const raw = Object.hasOwn(row.payload, field) ? row.payload[field] : undefined
    const hit = raw === null || raw === undefined ? undefined : table.get(String(raw))
    if (hit !== undefined) return withTarget(row, hit)
    if (hasDefault && dflt !== undefined) return withTarget(row, dflt)
    if (onMiss === 'fail') return terminalFailure(row, id, `lookup miss on ${field}`)
    if (onMiss === 'null') return withTarget(row, null)
    return row
  }

  return {
    id,
    kind: 'lookup',
    apply(rows): Promise<TransformResult> {
      const ok: RowEnvelope[] = []
      const failed: RowFailure[] = []
      for (const r of rows) {
        const res = lookupRow(r)
        if ('stepId' in res) failed.push(res)
        else ok.push(res)
      }
      return Promise.resolve({ ok, failed })
    },
  }
}
