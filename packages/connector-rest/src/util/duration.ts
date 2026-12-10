const UNIT: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }

/** Parses a duration string like `500ms`, `30s`, `15m`, `1h`, `30d` into milliseconds. */
export function parseDuration(s: string): number {
  const m = /^([0-9]+)(ms|s|m|h|d)$/.exec(s)
  if (!m) throw new Error(`invalid duration "${s}" (expected e.g. 500ms, 30s, 15m, 1h, 30d)`)
  const [, amount, unit] = m
  return Number(amount) * (UNIT[unit as string] as number)
}
