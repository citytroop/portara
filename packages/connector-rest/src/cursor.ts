import type { Cursor, JsonValue } from '@portara-io/core'

import type { WindowSpec } from './plan.js'

const DEFAULT_SPEC: WindowSpec = { format: 'date', zone: 'utc', overlapMs: 0 }

/** The `{{ window.* }}` template variables of one read. */
export interface WindowVars {
  /** Lower bound; absent when there is neither a cursor nor a configured start. */
  from?: string
  /** Upper bound: the end of today, stable within a UTC day so reruns hit the cache. */
  to: string
  /** Today's date (YYYY-MM-DD). */
  today: string
}

function format(d: Date, spec: WindowSpec): string {
  if (spec.format === 'date') return d.toISOString().slice(0, 10)
  return spec.zone === 'utc' ? d.toISOString() : d.toISOString().slice(0, 19)
}

/**
 * The window a stream reads: `from` is the resume cursor minus the overlap (or
 * the configured `start` when there is no usable cursor), `to` is the end of
 * today. An unparseable cursor falls back to `start`, which re-reads more
 * rather than silently skipping rows.
 */
export function windowFor(
  cursor: Cursor | undefined,
  spec: WindowSpec | undefined,
  now: Date,
): WindowVars {
  const s = spec ?? DEFAULT_SPEC
  const today = now.toISOString().slice(0, 10)
  const endOfDay = new Date(`${today}T23:59:59.000Z`)

  let from: string | undefined
  const cursorAt = cursor?.kind === 'timestamp' ? Date.parse(String(cursor.value)) : NaN
  if (!Number.isNaN(cursorAt)) from = format(new Date(cursorAt - s.overlapMs), s)
  else if (s.start !== undefined) {
    const startAt = Date.parse(s.start)
    from = Number.isNaN(startAt) ? s.start : format(new Date(startAt), s)
  }

  return { ...(from !== undefined ? { from } : {}), to: format(endOfDay, s), today }
}

/** The larger of two cursor values; null and undefined never win. */
export function maxCursor(
  a: JsonValue | undefined,
  b: JsonValue | undefined,
): JsonValue | undefined {
  if (a === undefined || a === null) return b === null ? undefined : b
  if (b === undefined || b === null) return a
  if (typeof a === 'number' && typeof b === 'number') return Math.max(a, b)
  return String(a) >= String(b) ? a : b
}
