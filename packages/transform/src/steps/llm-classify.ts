import type {
  EngineContext,
  JsonObject,
  JsonValue,
  RowEnvelope,
  RowFailure,
  TransformResult,
} from '@portara-io/core'
import type {
  CacheEntry,
  ClassifyProvider,
  LlmRunReport,
  RawAnswer,
  SentRecord,
  Taxonomy,
} from '@portara-io/llm'

import { canonicalJson } from '@portara-io/core'
import {
  answerSchema,
  cacheKey,
  checkAnswerShape,
  CostLedger,
  createAnthropicProvider,
  foldName,
  LlmCache,
  LlmConfigError,
  NameBook,
  NEEDS_REVIEW,
  parseTaxonomy,
  ProviderRefusalError,
  ProviderUnavailableError,
  renderSystem,
  renderUser,
  resolveFlags,
  resolvePath,
} from '@portara-io/llm'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { stringify } from 'yaml'

import type { CompiledExpression } from '../expression.js'
import type { CompiledStep, CompileOptions } from '../types.js'

import { compileExpression } from '../expression.js'
import { setOwn } from '../own.js'
import { terminalFailure } from './failure.js'

export interface LlmClassifyParams {
  when?: string
  instructions: string
  taxonomy?: string
  send: string[]
  model?: string
  promptVersion?: number
  /** Review flags the model may attach: name -> meaning. `needs-review` is always available. */
  flags?: Record<string, string>
  batchSize?: number
  minConfidence?: number
  onLowConfidence?: 'unclassified' | 'flag'
  cache?: boolean
  apiKey?: string
}

const DISCOVERED_FILE = 'categories.discovered.yml'
const DISCOVERED_NEW_FILE = 'categories.discovered.new.yml'
/** The first line of a generated draft starts with this; a file without it has been edited by hand. */
const DISCOVERED_HEADER = '# Discovered by llm-classify'

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** Own-property walk of a dotted path; undefined when any segment is missing or inherited. */
export function pickPath(payload: JsonObject, path: string): JsonValue | undefined {
  let cur: JsonValue = payload
  for (const seg of path.split('.')) {
    if (!isRecord(cur) || !Object.hasOwn(cur, seg)) return undefined
    cur = (cur as JsonObject)[seg] as JsonValue
  }
  return cur
}

/** The string entries of an existing `payload.flags` array, own property only. */
function existingFlags(payload: JsonObject): string[] {
  const f = Object.hasOwn(payload, 'flags') ? payload['flags'] : undefined
  return Array.isArray(f) ? f.filter((x): x is string => typeof x === 'string') : []
}

const union = (...lists: string[][]): string[] => [...new Set(lists.flat())]

function withFields(row: RowEnvelope, fields: Record<string, JsonValue>): RowEnvelope {
  const payload = { ...row.payload }
  for (const [k, v] of Object.entries(fields)) setOwn(payload, k, v)
  return { ...row, payload }
}

/** Marks a row the model could not place: the four category fields null, categoryMethod 'unclassified', categoryNote = reason, flags ∪ 'needs-review'. Never a failure. */
export function markUnclassified(row: RowEnvelope, reason: string): RowEnvelope {
  return withFields(row, {
    categoryGroup: null,
    category: null,
    categoryDetail: null,
    categoryConfidence: null,
    categoryMethod: 'unclassified',
    categoryNote: reason,
    flags: union(existingFlags(row.payload), [NEEDS_REVIEW]),
  })
}

type Outcome =
  | {
      kind: 'classified'
      categoryGroup: string
      category: string
      categoryDetail: string | null
      confidence: number
      note: string
      flags: string[]
    }
  | { kind: 'unclassified'; reason: string }

const unclassified = (reason: string): Outcome => ({ kind: 'unclassified', reason })

const pathText = (g: string, c: string, d: string | null): string =>
  d === null ? `${g} > ${c}` : `${g} > ${c} > ${d}`

/** An answer as returned, without its index (the cache's shape). */
function withoutIndex(a: Record<string, unknown>): Omit<RawAnswer, 'index'> {
  return Object.fromEntries(Object.entries(a).filter(([k]) => k !== 'index')) as unknown as Omit<
    RawAnswer,
    'index'
  >
}

async function readText(baseDir: string, file: string, what: string): Promise<string> {
  try {
    return await readFile(resolve(baseDir, file), 'utf8')
  } catch {
    throw new Error(`${what} file "${file}" cannot be read`)
  }
}

/** One YAML scalar on one line: plain when safe, quoted otherwise. */
function yamlName(name: string): string {
  const s = stringify(name, { lineWidth: 0 }).replace(/\n$/, '')
  return s.includes('\n') ? JSON.stringify(name) : s
}

const byFolded =
  <T>(name: (x: T) => string) =>
  (a: T, b: T): number => {
    const fa = foldName(name(a))
    const fb = foldName(name(b))
    return fa < fb ? -1 : fa > fb ? 1 : 0
  }

type Snapshot = ReturnType<NameBook['snapshot']>

/**
 * A taxonomy holds each folded name once, so open mode may adopt a name only at
 * the place it already has in the book (or at a new place when it is unused).
 * Returns the first folded name of (group, category, detail) that is already
 * used elsewhere, the answer's own levels included; undefined when adoptable.
 */
function nameConflict(
  book: NameBook,
  group: string,
  category: string,
  detail: string | null,
): string | undefined {
  const used = new Map<string, string>()
  for (const g of book.snapshot()) {
    const fg = foldName(g.name)
    used.set(fg, 'g')
    for (const c of g.categories) {
      const fc = foldName(c.name)
      used.set(fc, `c\u0000${fg}`)
      for (const d of c.details) used.set(foldName(d), `d\u0000${fg}\u0000${fc}`)
    }
  }
  const fg = foldName(group)
  const fc = foldName(category)
  const wanted: [string, string][] = [
    [fg, 'g'],
    [fc, `c\u0000${fg}`],
  ]
  if (detail !== null) wanted.push([foldName(detail), `d\u0000${fg}\u0000${fc}`])
  for (const [name, place] of wanted) {
    const at = used.get(name)
    if (at !== undefined && at !== place) return name
    used.set(name, place)
  }
  return undefined
}

function sortedSnapshot(book: NameBook): Snapshot {
  return book
    .snapshot()
    .sort(byFolded((g) => g.name))
    .map((g) => ({
      name: g.name,
      categories: g.categories
        .sort(byFolded((c) => c.name))
        .map((c) => ({ name: c.name, details: c.details.sort(byFolded((d) => d)) })),
    }))
}

export async function buildLlmClassifyStep(
  id: string,
  params: LlmClassifyParams,
  opts: CompileOptions,
): Promise<CompiledStep> {
  const model = params.model ?? 'claude-opus-5-5'
  const promptVersion = params.promptVersion ?? 1
  const batchSize = params.batchSize ?? 50
  const minConfidence = params.minConfidence ?? 0.7
  const onLow = params.onLowConfidence ?? 'unclassified'
  const useCache = params.cache !== false
  const send = params.send

  const instructions = await readText(opts.baseDir, params.instructions, 'instructions')
  let taxonomy: Taxonomy | undefined
  if (params.taxonomy !== undefined) {
    taxonomy = parseTaxonomy(await readText(opts.baseDir, params.taxonomy, 'taxonomy'))
  }
  const open = taxonomy === undefined
  const when: CompiledExpression | undefined =
    params.when === undefined ? undefined : compileExpression(params.when)

  const flags = resolveFlags(params.flags)
  const flagNames = flags.map((f) => f.name)
  const system = renderSystem({ instructions, taxonomy, promptVersion, flags })
  const schema = answerSchema(taxonomy, flagNames)
  const ledger = new CostLedger(model)
  const book = new NameBook()
  /** Rows per adopted name, keyed by the path text (`G`, `G > C`, `G > C > D`). */
  const counts = new Map<string, number>()
  let classifiedRows = 0
  let provider: ClassifyProvider | undefined
  /** The kind cache entries are written under; a real (anthropic) run accepts only its own entries. */
  const providerKind = opts.llm?.provider?.kind ?? 'anthropic'

  function getProvider(): ClassifyProvider {
    provider ??=
      opts.llm?.provider ??
      createAnthropicProvider({
        model,
        ...(params.apiKey !== undefined ? { apiKey: params.apiKey } : {}),
      })
    return provider
  }

  /** Cache read; a corrupt or mismatched file is a miss (the next put overwrites it). */
  async function cacheGet(
    cache: LlmCache,
    key: string,
    ctx: EngineContext,
  ): Promise<CacheEntry | undefined> {
    let entry: CacheEntry | undefined
    try {
      entry = await cache.get(key)
    } catch (e) {
      ctx.logger.warn(`${id}: cache entry ${key} cannot be read; asking the model again`, {
        error: e instanceof Error ? e.message : String(e),
      })
      return undefined
    }
    if (entry === undefined) return undefined
    if (!isRecord(entry) || entry.key !== key || !isRecord(entry.answer)) {
      ctx.logger.warn(`${id}: cache entry ${key} does not match its key; asking the model again`)
      return undefined
    }
    // A fixture or scripted answer never stands in for a real model's answer.
    if (providerKind === 'anthropic' && entry.provider !== 'anthropic') return undefined
    return entry
  }

  /** Turns one answer (fresh or cached, without its index) into an outcome; adopts open-mode names it keeps. */
  function judge(answer: unknown): Outcome {
    const shapeError = checkAnswerShape(
      isRecord(answer) ? { ...answer, index: 0 } : answer,
      flagNames,
    )
    if (shapeError !== undefined) return unclassified(shapeError)
    const a = answer as Omit<RawAnswer, 'index'>
    let names: { categoryGroup: string; category: string; categoryDetail: string | null }
    if (taxonomy) {
      const r = resolvePath(taxonomy, a.categoryGroup, a.category, a.categoryDetail)
      if (!r.ok) return unclassified(r.error)
      names = r
    } else {
      if (foldName(a.categoryGroup) === '') return unclassified('categoryGroup is empty')
      if (foldName(a.category) === '') return unclassified('category is empty')
      if (a.categoryDetail !== null && foldName(a.categoryDetail) === '') {
        return unclassified('categoryDetail is empty')
      }
      names = {
        categoryGroup: a.categoryGroup.trim(),
        category: a.category.trim(),
        categoryDetail: a.categoryDetail === null ? null : a.categoryDetail.trim(),
      }
    }
    const low = a.confidence < minConfidence
    if (low && onLow === 'unclassified') {
      const proposed = pathText(names.categoryGroup, names.category, names.categoryDetail)
      return unclassified(
        `low confidence ${String(a.confidence)} < ${String(minConfidence)}; model proposed ${proposed}: ${a.note}`,
      )
    }
    if (open) {
      const clash = nameConflict(book, names.categoryGroup, names.category, names.categoryDetail)
      if (clash !== undefined) {
        return unclassified(
          `name "${clash}" is already used at another place in the discovered taxonomy`,
        )
      }
      names = book.adopt(names.categoryGroup, names.category, names.categoryDetail)
    }
    return {
      kind: 'classified',
      ...names,
      confidence: a.confidence,
      note: a.note,
      flags: low ? union(a.flags, [NEEDS_REVIEW]) : a.flags,
    }
  }

  function count(o: Extract<Outcome, { kind: 'classified' }>): void {
    classifiedRows += 1
    const paths = [o.categoryGroup, `${o.categoryGroup} > ${o.category}`]
    if (o.categoryDetail !== null)
      paths.push(pathText(o.categoryGroup, o.category, o.categoryDetail))
    for (const p of paths) counts.set(p, (counts.get(p) ?? 0) + 1)
  }

  async function apply(rows: RowEnvelope[], ctx: EngineContext): Promise<TransformResult> {
    // 1–2. Select, and build each selected row's sent record in `send` order.
    const slots: (RowEnvelope | undefined)[] = []
    const failed: RowFailure[] = []
    const pending: { pos: number; row: RowEnvelope; item: string }[] = []
    const items = new Map<string, SentRecord>()
    let marked = 0
    rows.forEach((row, pos) => {
      let selected: boolean
      if (when) {
        try {
          selected = Boolean(when.evaluate(row.payload, row.meta))
        } catch {
          failed.push(terminalFailure(row, id, 'llm-classify when failed'))
          slots.push(undefined)
          return
        }
      } else {
        selected = !Object.hasOwn(row.payload, 'category') || row.payload['category'] === null
      }
      if (!selected) {
        slots.push(row)
        return
      }
      const sent: SentRecord = {}
      for (const path of send) {
        const v = pickPath(row.payload, path)
        if (v !== null && typeof v === 'object') {
          // The recipe is wrong, not the data: a whole object would carry every field under it.
          throw new LlmConfigError(
            `send field "${path}" is ${Array.isArray(v) ? 'an array' : 'an object'} on row ${row.meta.idempotencyKey}: send a leaf field such as ${path}.name`,
          )
        }
        if (v !== undefined) setOwn(sent, path, v)
      }
      if (Object.keys(sent).length === 0) {
        slots.push(markUnclassified(row, 'no send field present'))
        marked += 1
        return
      }
      const item = canonicalJson(sent)
      if (!items.has(item)) items.set(item, sent)
      pending.push({ pos, row, item })
      slots.push(undefined)
    })

    // 3. Distinct items in a stable order; cache lookups.
    const order = [...items.keys()].sort()
    const sentOf = (item: string): SentRecord => items.get(item) as SentRecord
    const keyOf = (item: string): string =>
      cacheKey({ model, promptVersion, system, sent: sentOf(item) })
    const cache = useCache ? new LlmCache(join(ctx.workDir, 'llm-cache')) : undefined
    const outcomes = new Map<string, Outcome>()
    const misses: string[] = []
    const hits: [string, unknown][] = []
    for (const item of order) {
      const entry = cache ? await cacheGet(cache, keyOf(item), ctx) : undefined
      if (entry) hits.push([item, entry.answer])
      else misses.push(item)
    }
    ledger.addCacheHits(hits.length)
    for (const [item, answer] of hits) outcomes.set(item, judge(answer))

    // 4–6. Misses, batchSize per call.
    for (let start = 0; start < misses.length; start += batchSize) {
      const batch = misses.slice(start, start + batchSize)
      const sentItems = batch.map(sentOf)
      const p = getProvider()
      let res
      try {
        res = await p.classify({
          model,
          system,
          user: renderUser(sentItems, open ? book.snapshot() : undefined),
          schema,
          items: sentItems,
        })
      } catch (e) {
        let reason: string
        if (e instanceof ProviderUnavailableError) reason = `provider unavailable: ${e.message}`
        else if (e instanceof ProviderRefusalError) reason = e.message
        else throw e
        ledger.addFailedCall()
        for (const item of batch) outcomes.set(item, unclassified(reason))
        continue
      }
      ledger.addCall(res.usage, batch.length)

      const byIndex = new Map<number, Record<string, unknown>[]>()
      for (const a of res.answers as unknown[]) {
        if (!isRecord(a)) continue
        const idx = a['index']
        if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= batch.length) {
          continue
        }
        byIndex.set(idx, [...(byIndex.get(idx) ?? []), a])
      }
      // Every single answer is cached as returned before any row is updated.
      if (cache) {
        for (const [idx, list] of byIndex) {
          const item = batch[idx] as string
          if (list.length !== 1) continue
          await cache.put({
            key: keyOf(item),
            provider: providerKind,
            model,
            promptVersion,
            sent: sentOf(item),
            answer: withoutIndex(list[0] as Record<string, unknown>),
          })
        }
      }
      batch.forEach((item, idx) => {
        const list = byIndex.get(idx)
        if (list === undefined) {
          outcomes.set(
            item,
            unclassified(
              res.truncated
                ? 'answer truncated by max_tokens: lower batchSize'
                : 'no answer from the model',
            ),
          )
        } else if (list.length > 1) {
          outcomes.set(item, unclassified('duplicate answer'))
        } else {
          outcomes.set(item, judge(withoutIndex(list[0] as Record<string, unknown>)))
        }
      })
    }

    // 7–8. Update the rows.
    for (const { pos, row, item } of pending) {
      const o = outcomes.get(item) ?? unclassified('no answer from the model')
      if (o.kind === 'unclassified') {
        slots[pos] = markUnclassified(row, o.reason)
        marked += 1
        continue
      }
      slots[pos] = withFields(row, {
        categoryGroup: o.categoryGroup,
        category: o.category,
        categoryDetail: o.categoryDetail,
        categoryConfidence: o.confidence,
        categoryMethod: 'llm',
        categoryNote: o.note,
        flags: union(existingFlags(row.payload), o.flags),
      })
      if (open) count(o)
    }
    ledger.addUnclassified(marked)

    const ok = slots.filter((r): r is RowEnvelope => r !== undefined)
    return { ok, failed }
  }

  function discoveredLines(): string[] {
    const lines: string[] = []
    for (const g of sortedSnapshot(book)) {
      lines.push(g.name)
      for (const c of g.categories) {
        lines.push(`${g.name} > ${c.name}`)
        for (const d of c.details) lines.push(pathText(g.name, c.name, d))
      }
    }
    return lines
  }

  function discoveredYaml(): string {
    const n = (path: string): string => `# ${String(counts.get(path) ?? 0)} rows`
    const lines = [
      `# Discovered by llm-classify (${id}): ${String(classifiedRows)} rows. Review, edit, then reference this file as taxonomy: to close the list.`,
    ]
    for (const g of sortedSnapshot(book)) {
      lines.push(`- ${yamlName(g.name)}: ${n(g.name)}`)
      for (const c of g.categories) {
        const cPath = `${g.name} > ${c.name}`
        if (c.details.length === 0) {
          lines.push(`    - ${yamlName(c.name)} ${n(cPath)}`)
          continue
        }
        lines.push(`    - ${yamlName(c.name)}: ${n(cPath)}`)
        for (const d of c.details) {
          lines.push(`        - ${yamlName(d)} ${n(pathText(g.name, c.name, d))}`)
        }
      }
    }
    return `${lines.join('\n')}\n`
  }

  return {
    id,
    kind: 'llm-classify',
    apply,
    async finish(ctx: EngineContext): Promise<void> {
      if (!open) return
      const target = resolve(opts.baseDir, DISCOVERED_FILE)
      const text = discoveredYaml()
      let existing: string | undefined
      try {
        existing = await readFile(target, 'utf8')
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
      }
      // Still our draft (or absent): regenerate it. Edited by hand (header gone): leave it alone.
      if (existing === undefined || existing.startsWith(DISCOVERED_HEADER) || existing === text) {
        if (existing !== text) await writeFile(target, text, 'utf8')
        return
      }
      const fresh = resolve(opts.baseDir, DISCOVERED_NEW_FILE)
      await writeFile(fresh, text, 'utf8')
      ctx.logger.warn(
        `${id}: ${DISCOVERED_FILE} has been edited (its generated header line is gone) and is left alone; the fresh draft is in ${DISCOVERED_NEW_FILE}`,
        { file: target, draft: fresh },
      )
    },
    report(): LlmRunReport {
      const r = ledger.report()
      return open ? { ...r, discovered: discoveredLines() } : r
    },
  }
}
