import type { ValidationIssue } from '@portara-io/core'

/** Parse a `--flag <n>` count: an integer >= `min`, else a usage issue. Absent gives `fallback`. */
export function parseCount(
  value: string | undefined,
  name: string,
  fallback: number,
  min = 1,
): { ok: true; value: number } | { ok: false; issue: ValidationIssue } {
  if (value === undefined) return { ok: true, value: fallback }
  const n = /^\d+$/.test(value.trim()) ? Number(value) : Number.NaN
  if (!Number.isSafeInteger(n) || n < min) {
    const what = min === 0 ? 'a non-negative integer' : 'a positive integer'
    return {
      ok: false,
      issue: { path: '', message: `${name}: expected ${what}, got "${value}"`, keyword: 'usage' },
    }
  }
  return { ok: true, value: n }
}
