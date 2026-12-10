import { readFile } from 'node:fs/promises'

import type { SentRecord } from './prompt.js'
import type { ClassifyProvider, ClassifyRequest, ClassifyResponse } from './provider.js'
import type { RawAnswer } from './schema.js'

import { LlmConfigError } from './errors.js'

export interface FixtureAnswer {
  /** Subset equality on the sent record: every key here equals the item's value. */
  match: SentRecord
  answer: Omit<RawAnswer, 'index'>
}
export interface FixtureFile {
  answers: FixtureAnswer[]
}

const ZERO_USAGE = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function matches(match: SentRecord, item: SentRecord): boolean {
  return Object.entries(match).every(
    ([k, v]) => Object.hasOwn(item, k) && JSON.stringify(item[k]) === JSON.stringify(v),
  )
}

/** Replays recorded answers; the offline provider for tests and fixtures runs. */
export class FixtureProvider implements ClassifyProvider {
  readonly kind = 'fixture'
  calls = 0
  requests: ClassifyRequest[] = []

  constructor(private readonly answers: FixtureAnswer[]) {}

  static async fromFile(path: string): Promise<FixtureProvider> {
    let parsed: unknown
    try {
      parsed = JSON.parse(await readFile(path, 'utf8'))
    } catch (err) {
      throw new LlmConfigError(
        `cannot read LLM fixture file ${path}: ${err instanceof Error ? err.message : String(err)}`,
      )
    }
    if (!isRecord(parsed) || !Array.isArray(parsed.answers)) {
      throw new LlmConfigError(`LLM fixture file ${path} must be { "answers": [...] }`)
    }
    const answers: FixtureAnswer[] = []
    for (const [i, entry] of (parsed.answers as unknown[]).entries()) {
      if (!isRecord(entry) || !isRecord(entry.match) || !isRecord(entry.answer)) {
        throw new LlmConfigError(
          `LLM fixture file ${path}: answers[${i}] needs a "match" object and an "answer" object`,
        )
      }
      answers.push(entry as unknown as FixtureAnswer)
    }
    return new FixtureProvider(answers)
  }

  classify(req: ClassifyRequest): Promise<ClassifyResponse> {
    this.calls += 1
    this.requests.push(req)
    const answers: RawAnswer[] = []
    req.items.forEach((item, index) => {
      const hit = this.answers.find((a) => matches(a.match, item))
      if (hit) answers.push({ index, ...hit.answer })
    })
    return Promise.resolve({ answers, usage: { ...ZERO_USAGE }, truncated: false })
  }
}

/** Each call consumes the next script entry: a response is returned, an Error is thrown. */
export class ScriptedProvider implements ClassifyProvider {
  readonly kind = 'scripted'
  calls = 0
  requests: ClassifyRequest[] = []
  private next = 0

  constructor(private readonly script: (ClassifyResponse | Error)[]) {}

  classify(req: ClassifyRequest): Promise<ClassifyResponse> {
    this.calls += 1
    this.requests.push(req)
    const entry = this.script[this.next]
    this.next += 1
    if (entry === undefined) return Promise.reject(new Error('scripted provider exhausted'))
    if (entry instanceof Error) return Promise.reject(entry)
    return Promise.resolve(entry)
  }
}
