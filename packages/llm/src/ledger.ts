export interface Usage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

export interface LlmRunReport {
  calls: number
  /** Calls that ended in ProviderUnavailableError or ProviderRefusalError. */
  failedCalls: number
  sent: number
  cacheHits: number
  /** Rows the step marked categoryMethod 'unclassified'. */
  unclassified: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  estimatedUsd: number | null
  discovered?: string[]
}

/** USD per million tokens. Cache reads at 0.1× input, cache writes at 1.25× input (builder's assumption, stated in the guide). */
export const PRICES: Record<string, { input: number; output: number }> = {
  'claude-opus-5-5': { input: 4, output: 20 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
}

const CACHE_READ_FACTOR = 0.1
const CACHE_WRITE_FACTOR = 1.25

export class CostLedger {
  private calls = 0
  private failedCalls = 0
  private sent = 0
  private cacheHits = 0
  private unclassified = 0
  private inputTokens = 0
  private outputTokens = 0
  private cacheReadTokens = 0
  private cacheWriteTokens = 0

  constructor(private readonly model: string) {}

  addCall(usage: Usage, itemsSent: number): void {
    this.calls += 1
    this.sent += itemsSent
    this.inputTokens += usage.inputTokens
    this.outputTokens += usage.outputTokens
    this.cacheReadTokens += usage.cacheReadTokens
    this.cacheWriteTokens += usage.cacheWriteTokens
  }

  addCacheHits(n: number): void {
    this.cacheHits += n
  }

  addFailedCall(): void {
    this.failedCalls += 1
  }

  addUnclassified(n: number): void {
    this.unclassified += n
  }

  report(): LlmRunReport {
    return {
      calls: this.calls,
      failedCalls: this.failedCalls,
      sent: this.sent,
      cacheHits: this.cacheHits,
      unclassified: this.unclassified,
      inputTokens: this.inputTokens,
      outputTokens: this.outputTokens,
      cacheReadTokens: this.cacheReadTokens,
      cacheWriteTokens: this.cacheWriteTokens,
      estimatedUsd: this.estimateUsd(),
    }
  }

  private estimateUsd(): number | null {
    const price = Object.hasOwn(PRICES, this.model) ? PRICES[this.model] : undefined
    if (price === undefined) return null
    const usd =
      (this.inputTokens * price.input +
        this.outputTokens * price.output +
        this.cacheReadTokens * price.input * CACHE_READ_FACTOR +
        this.cacheWriteTokens * price.input * CACHE_WRITE_FACTOR) /
      1_000_000
    return Math.round(usd * 10_000) / 10_000
  }
}
