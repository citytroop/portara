import type { JsonObject } from './types/json.js'

import { contentHashKey, naturalKey } from './idempotency.js'

/** How a stream's idempotency keys are computed at extraction. */
export type KeyStrategy =
  | { kind: 'natural'; fields: string[] }
  | { kind: 'content-hash' }
  | {
      kind: 'custom'
      keyFor: (
        payload: JsonObject,
        partitionKey: string,
        occurrenceOf: (base: string) => number,
      ) => string
    }

/**
 * Computes a stream's idempotency keys at extraction. The occurrence counter of
 * the content-hash strategy is scoped to a cursor-stable partition: identical
 * rows sharing one cursor value are numbered 0, 1, … in source order, and the
 * count restarts in the next partition (specs/engine-contract.md).
 */
export class KeyComputer {
  /** `${partition}\u0000${base}` → next occurrence number. */
  private readonly seen = new Map<string, number>()

  constructor(
    private readonly strategy: KeyStrategy,
    private readonly streamId: string,
  ) {}

  keyFor(payload: JsonObject, partitionKey: string): string {
    const occurrenceOf = (base: string): number => {
      const k = `${partitionKey}\u0000${base}`
      const n = this.seen.get(k) ?? 0
      this.seen.set(k, n + 1)
      return n
    }
    switch (this.strategy.kind) {
      case 'natural':
        return naturalKey(payload, this.streamId, this.strategy.fields)
      case 'content-hash': {
        const base = contentHashKey(payload, this.streamId)
        return contentHashKey(payload, this.streamId, occurrenceOf(base))
      }
      case 'custom':
        return this.strategy.keyFor(payload, partitionKey, occurrenceOf)
    }
  }
}
