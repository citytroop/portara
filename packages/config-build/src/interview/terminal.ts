import type { JsonValue } from '@portara-io/core'

import { createInterface } from 'node:readline'

import type { Answers, Question, QuestionOption } from './question.js'

import { ENV_REF } from './question.js'

export interface TerminalIo {
  input: NodeJS.ReadableStream
  output: NodeJS.WritableStream
}

const OPERATIONS = ['none', 'negate', 'first', 'concat', 'lookup', 'capture', 'const'] as const

export function formatQuestion(q: Question): string {
  const lines = [`${q.message}  [${q.property}]`]
  for (const [i, o] of (q.options ?? []).entries()) {
    lines.push(
      `  ${i + 1}) ${o.label ?? (typeof o.value === 'string' ? o.value : JSON.stringify(o.value))}${o.description === undefined ? '' : `  — ${o.description}`}`,
    )
  }
  if (q.default !== undefined) lines.push(`  (default: ${JSON.stringify(q.default)})`)
  return lines.join('\n')
}

/** Asks each question on the given streams and returns the answers given; an optional question skipped is absent. */
export async function askOnTerminal(questions: Question[], io: TerminalIo): Promise<Answers> {
  const rl = createInterface({ input: io.input, output: io.output, terminal: false })
  const say = (s: string): void => {
    io.output.write(`${s}\n`)
  }
  // Lines are queued as they arrive: readline emits a burst of buffered lines in one tick, and rl.question() would drop them.
  const queue: string[] = []
  let ended = false
  let waiter: (() => void) | undefined
  rl.on('line', (l) => {
    queue.push(l)
    waiter?.()
  })
  rl.on('close', () => {
    ended = true
    waiter?.()
  })
  const line = async (prompt: string): Promise<string> => {
    io.output.write(prompt)
    while (queue.length === 0) {
      if (ended) throw new Error('input ended before every question was answered')
      await new Promise<void>((resolve) => {
        waiter = resolve
      })
      waiter = undefined
    }
    return (queue.shift() as string).trim()
  }
  const pick = (text: string, options: QuestionOption[]): JsonValue | undefined => {
    const n = Number(text)
    if (/^\d+$/.test(text) && n >= 1 && n <= options.length)
      return (options[n - 1] as QuestionOption).value
    const byValue = options.find((o) => String(o.value) === text || o.label === text)
    return byValue?.value
  }
  const list = (text: string, options: QuestionOption[]): string[] =>
    text
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s !== '')
      .map((s) => String(pick(s, options) ?? s))

  const answers: Answers = {}
  try {
    for (const q of questions) {
      if (q.property === '/source/type' && q.options?.some((o) => o.interface !== undefined)) {
        answers[q.property] = await engineSteps(q)
        continue
      }
      const v = await ask(q)
      if (v !== undefined) answers[q.property] = v
    }
  } finally {
    rl.close()
  }
  return answers

  /** The three-step engine question (specs/draft-protocol.md, "The engine question"); Enter at each step follows the default engine. */
  async function engineSteps(q: Question): Promise<JsonValue> {
    const all = q.options ?? []
    const preferred = all.find((o) => q.default !== undefined && o.value === q.default)
    const interfaces = [
      ...new Set(all.map((o) => o.interface).filter((i): i is string => i !== undefined)),
    ]
    let iface: string | undefined
    if (interfaces.length > 1) {
      const hint =
        preferred?.interface === undefined
          ? ''
          : `\n  (default: ${JSON.stringify(preferred.interface)})`
      say(`What kind of source?\n${interfaces.map((i, n) => `  ${n + 1}) ${i}`).join('\n')}${hint}`)
      for (;;) {
        const t = await line('> ')
        iface =
          t === ''
            ? preferred?.interface
            : /^\d+$/.test(t)
              ? interfaces[Number(t) - 1]
              : interfaces.find((i) => i === t)
        if (iface !== undefined) break
        say('choose one of the numbers')
      }
    } else iface = interfaces[0]
    let pool = all.filter((o) => iface === undefined || o.interface === iface)
    const domains = [
      ...new Set(pool.map((o) => o.domain).filter((d): d is string => d !== undefined)),
    ]
    if (domains.length > 0) {
      const choices = ['none', ...domains]
      const fallback =
        preferred === undefined || preferred.interface !== iface
          ? undefined
          : (preferred.domain ?? 'none')
      say(
        `Is it for a specific function?\n${choices.map((d, n) => `  ${n + 1}) ${d}`).join('\n')}${fallback === undefined ? '' : `\n  (default: ${JSON.stringify(fallback)})`}`,
      )
      for (;;) {
        const t = await line('> ')
        const d =
          t === ''
            ? fallback
            : /^\d+$/.test(t)
              ? choices[Number(t) - 1]
              : choices.find((c) => c === t)
        if (d !== undefined) {
          pool = pool.filter((o) => (d === 'none' ? o.domain === undefined : o.domain === d))
          break
        }
        say('choose one of the numbers')
      }
    }
    const inPool = preferred !== undefined && pool.includes(preferred)
    const { default: _default, ...rest } = q
    say(formatQuestion(inPool ? { ...q, options: pool } : { ...rest, options: pool }))
    for (;;) {
      const t = await line('> ')
      const v = t === '' && inPool ? preferred.value : pick(t, pool)
      if (v !== undefined) return v
      say('choose one of the numbers')
    }
  }

  function parseJson(text: string): JsonValue | undefined {
    try {
      return JSON.parse(text) as JsonValue
    } catch {
      say('not valid JSON')
      return undefined
    }
  }

  /** Asks until the line parses as JSON (a JSON `null` is not distinguishable here and is re-asked). */
  async function askJson(prompt: string): Promise<JsonValue> {
    for (;;) {
      const v = parseJson(await line(prompt))
      if (v !== undefined) return v
    }
  }

  async function ask(q: Question): Promise<JsonValue | undefined> {
    say(formatQuestion(q))
    for (;;) {
      const prompt = q.kind === 'secret' ? '${env.NAME}> ' : '> '
      const t = await line(prompt)
      if (t === '') {
        // A secret has no default to fall back on: Enter asks again.
        if (q.default !== undefined && q.kind !== 'secret') return q.default
        // An optional choice skipped is declined (`null`), so the question closes; other optional questions stay unanswered.
        if (!q.required) return q.kind === 'choice' ? null : undefined
        say('an answer is required')
        continue
      }
      switch (q.kind) {
        case 'text':
          return t
        case 'secret':
          // Only the reference form is accepted; anything else may be the value, and is not repeated.
          if (ENV_REF.test(t)) return t
          say('write it as ${env.NAME}, the name of the environment variable that holds it')
          continue
        case 'number': {
          const n = Number(t)
          if (Number.isFinite(n)) return n
          say('a number, please')
          continue
        }
        case 'boolean':
          if (/^(y|yes|true)$/i.test(t)) return true
          if (/^(n|no|false)$/i.test(t)) return false
          say('y or n')
          continue
        case 'choice':
        case 'column': {
          const v = pick(t, q.options ?? [])
          if (v !== undefined) return v
          if (q.kind === 'column') return t // "other": a name not in the sample
          say('choose one of the numbers')
          continue
        }
        case 'columns':
          return list(t, q.options ?? [])
        case 'map':
          return mapExpression(t, q)
        case 'raw':
          return parseJson(t) ?? (await askJson('> '))
      }
    }
  }

  /** Column (or `-` for none), then an operation, then its parameters (specs/draft-protocol.md, "Question"). */
  async function mapExpression(first: string, q: Question): Promise<JsonValue> {
    const options = q.options ?? []
    const column = first === '-' ? undefined : String(pick(first, options) ?? first)
    say(`operation: ${OPERATIONS.join(' / ')} (empty for none)`)
    const op = await line('> ')
    switch (op) {
      case '':
      case 'none':
        return column ?? null
      case 'negate':
        return { negate: column ?? '' }
      case 'first': {
        say('columns in order of preference, comma-separated')
        return { first: list(await line('> '), options) }
      }
      case 'concat': {
        say('columns to join, comma-separated')
        const parts = list(await line('> '), options)
        say('separator (empty for a space)')
        const sep = await line('> ')
        return { concat: parts, separator: sep === '' ? ' ' : sep }
      }
      case 'lookup': {
        say('table as JSON, e.g. {"D": "debit", "C": "credit"}')
        const table = await askJson('> ')
        return { lookup: column ?? '', table }
      }
      case 'capture': {
        say('regular expression with one capture group')
        return { capture: column ?? '', pattern: await line('> ') }
      }
      case 'const': {
        say('the value as JSON (e.g. "EUR" or 12)')
        return { const: await askJson('> ') }
      }
      default:
        say('unknown operation; none used')
        return column ?? null
    }
  }
}
