import type { DestinationEngineModule, JsonObject } from '@portara-io/core'

import { canonicalJson } from '@portara-io/core'

import { ndjsonManifest } from './manifest.js'
import { FileDestination, unreadableTarget, type FileTargetConfig } from './shared.js'

class NdjsonDestination extends FileDestination {
  protected head(): string {
    return ''
  }
  protected encode(rows: JsonObject[]): string {
    return rows.map((r) => `${canonicalJson(r)}\n`).join('')
  }
  protected encodeAll(rows: JsonObject[]): string {
    return this.encode(rows)
  }
  protected async readRows(): Promise<JsonObject[]> {
    const out: JsonObject[] = []
    const lines = (await this.text()).split('\n')
    for (const [i, line] of lines.entries()) {
      if (line.trim() === '') continue
      try {
        out.push(JSON.parse(line) as JsonObject)
      } catch (e) {
        // The parser's own "(line 1 column N)" counts within the single line it was
        // handed, which would contradict the file line number given here.
        const why = (e as Error).message.replace(/\s*\(line \d+ column \d+\)\s*$/u, '')
        throw unreadableTarget(this.path, 'NDJSON', `line ${i + 1} is not valid JSON (${why})`)
      }
    }
    return out
  }

  /** One line, one JSON value: a tail that parses is a whole record. */
  protected override tailIsCompleteRecord(tail: string): Promise<boolean> {
    try {
      JSON.parse(tail)
      return Promise.resolve(true)
    } catch {
      return Promise.resolve(false)
    }
  }
  async count(): Promise<number> {
    return (await this.text()).split('\n').filter((l) => l.trim() !== '').length
  }
}

export const ndjsonDestination: DestinationEngineModule<FileTargetConfig> = {
  manifest: ndjsonManifest,
  create: (config, ctx) => new NdjsonDestination(config.path, ctx),
}
