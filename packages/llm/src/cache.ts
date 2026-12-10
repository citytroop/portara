import { canonicalJson, sha256Hex } from '@portara-io/core'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { RawAnswer } from './schema.js'

import { PROMPT_TEMPLATE_VERSION, type SentRecord } from './prompt.js'

export interface CacheKeyParts {
  model: string
  promptVersion: number
  system: string
  sent: SentRecord
}

/** sha256Hex(canonicalJson({ v: 1, templateVersion, ...parts })). Never includes the running name list. */
export function cacheKey(parts: CacheKeyParts): string {
  return sha256Hex(
    canonicalJson({
      v: 1,
      templateVersion: PROMPT_TEMPLATE_VERSION,
      model: parts.model,
      promptVersion: parts.promptVersion,
      system: parts.system,
      sent: parts.sent,
    }),
  )
}

export interface CacheEntry {
  key: string
  /** The provider kind that produced the answer; a real run treats any other (or none) as a miss. */
  provider: string
  model: string
  promptVersion: number
  sent: SentRecord
  answer: Omit<RawAnswer, 'index'>
}

/** One JSON file per answer under `<workDir>/llm-cache`, written atomically. */
export class LlmCache {
  constructor(private readonly dir: string) {}

  async get(key: string): Promise<CacheEntry | undefined> {
    let text: string
    try {
      text = await readFile(join(this.dir, `${key}.json`), 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw err
    }
    return JSON.parse(text) as CacheEntry
  }

  async put(entry: CacheEntry): Promise<void> {
    await mkdir(this.dir, { recursive: true })
    const final = join(this.dir, `${entry.key}.json`)
    const tmp = `${final}.${randomUUID()}.tmp`
    await writeFile(tmp, JSON.stringify(entry), 'utf8')
    await rename(tmp, final)
  }
}
