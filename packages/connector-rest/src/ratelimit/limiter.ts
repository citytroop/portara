import { readFileSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

import { BudgetExhaustedError } from '../errors.js'

interface Ledger {
  day: string
  buckets: Record<string, number>
}

const isEnoent = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && (err as NodeJS.ErrnoException).code === 'ENOENT'

/**
 * A ledger file that is present but unreadable is never treated as "no calls
 * made yet": resetting the budget on corruption is exactly the failure mode a
 * daily budget exists to prevent. It fails closed, like `SessionStore.load()`,
 * and says how to reset it deliberately.
 */
function parseLedger(text: string, path: string): Ledger {
  const corrupt = (): never => {
    throw new Error(`corrupt rate-limit ledger: ${path} — delete it to reset the budget`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return corrupt()
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return corrupt()
  const { day, buckets } = parsed as { day?: unknown; buckets?: unknown }
  if (typeof day !== 'string') return corrupt()
  if (typeof buckets !== 'object' || buckets === null || Array.isArray(buckets)) return corrupt()
  if (Object.values(buckets).some((v) => typeof v !== 'number' || !Number.isFinite(v))) {
    return corrupt()
  }
  return { day, buckets: buckets as Record<string, number> }
}

export interface RateLimiterOptions {
  /** Where the daily-usage ledger is persisted, e.g. `.portara/rate-limit.json`. */
  ledgerPath: string
  /** Per-bucket calls allowed per UTC day. Unset means unbounded. */
  maxCallsPerDay?: number
  /** Minimum spacing between calls to any bucket, regardless of budget. */
  minIntervalMs?: number
  now: () => Date
  sleep: (ms: number) => Promise<void>
}

/**
 * Enforces a per-bucket daily call budget and a minimum interval between calls,
 * backed by a ledger file so the budget survives process restarts within the
 * same UTC day. A new UTC day resets every bucket's count to zero.
 */
export class RateLimiter {
  private ledger: Ledger | undefined
  private lastCallAt = -Infinity

  constructor(private readonly o: RateLimiterOptions) {}

  /**
   * Today's per-bucket usage. A run served entirely from the response cache
   * never calls `acquire()`, so the persisted ledger is loaded here too —
   * synchronously, because callers report usage from a plain getter.
   */
  usage(): Record<string, number> {
    const day = today(this.o.now())
    if (!this.ledger) {
      let text: string
      try {
        text = readFileSync(this.o.ledgerPath, 'utf8')
      } catch (err) {
        if (isEnoent(err)) return {}
        throw err
      }
      this.ledger = parseLedger(text, this.o.ledgerPath)
    }
    if (this.ledger.day !== day) this.ledger = { day, buckets: {} }
    return { ...this.ledger.buckets }
  }

  async acquire(bucket: string): Promise<void> {
    const now = this.o.now()
    const day = today(now)
    const ledger = await this.load(day)
    const count = ledger.buckets[bucket] ?? 0

    if (this.o.maxCallsPerDay !== undefined && count >= this.o.maxCallsPerDay) {
      const resetsAt = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1),
      ).toISOString()
      throw new BudgetExhaustedError(bucket, this.o.maxCallsPerDay, resetsAt)
    }

    const wait = this.lastCallAt + (this.o.minIntervalMs ?? 0) - now.getTime()
    if (wait > 0) await this.o.sleep(wait)
    this.lastCallAt = this.o.now().getTime()

    ledger.buckets[bucket] = count + 1
    await this.save(ledger)
  }

  private async load(day: string): Promise<Ledger> {
    if (!this.ledger) {
      let text: string | undefined
      try {
        text = await readFile(this.o.ledgerPath, 'utf8')
      } catch (err) {
        // Only a missing ledger starts an empty one.
        if (!isEnoent(err)) throw err
      }
      this.ledger = text === undefined ? { day, buckets: {} } : parseLedger(text, this.o.ledgerPath)
    }
    if (this.ledger.day !== day) this.ledger = { day, buckets: {} }
    return this.ledger
  }

  /**
   * Written through a temporary file and renamed over the real one: a process
   * killed mid-write leaves the previous ledger intact rather than a truncated
   * file that the next run would have to refuse.
   */
  private async save(ledger: Ledger): Promise<void> {
    await mkdir(dirname(this.o.ledgerPath), { recursive: true })
    const tmp = `${this.o.ledgerPath}.tmp`
    await writeFile(tmp, JSON.stringify(ledger, null, 2), 'utf8')
    await rename(tmp, this.o.ledgerPath)
  }
}

function today(d: Date): string {
  return d.toISOString().slice(0, 10)
}
