export interface BackoffOptions {
  baseDelayMs: number
  maxDelayMs: number
}

/** Exponential backoff with full jitter in [0.5, 1.5) × base·2^attempt, capped; a Retry-After hint wins but is capped too. */
export function delayFor(
  attempt: number,
  opts: BackoffOptions,
  retryAfterMs?: number,
  random: () => number = Math.random,
): number {
  if (retryAfterMs !== undefined) return Math.min(retryAfterMs, opts.maxDelayMs)
  const exp = opts.baseDelayMs * 2 ** attempt
  return Math.min(opts.maxDelayMs, Math.round(exp * (0.5 + random())))
}

export function parseRetryAfter(header: string | undefined, now: Date): number | undefined {
  if (!header) return undefined
  const secs = Number(header)
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000)
  const at = Date.parse(header)
  return Number.isNaN(at) ? undefined : Math.max(0, at - now.getTime())
}
