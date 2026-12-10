import type { DestinationEngineModule, JsonObject } from '@portara-io/core'

import { canonicalize } from '@portara-io/core'

import { jsonManifest } from './manifest.js'
import { FileDestination, unreadableTarget, type FileTargetConfig } from './shared.js'

class JsonDestination extends FileDestination {
  protected override readonly buffersReplace = true
  protected override readonly allowsAppend = false

  protected head(): string {
    return this.encodeAll([])
  }
  protected encode(rows: JsonObject[]): string {
    return this.encodeAll(rows)
  }
  protected encodeAll(rows: JsonObject[]): string {
    return `${JSON.stringify(canonicalize(rows), null, 2)}\n`
  }
  protected async readRows(): Promise<JsonObject[]> {
    const text = await this.text()
    if (text.trim() === '') return []
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch (e) {
      throw unreadableTarget(this.path, 'JSON', (e as Error).message)
    }
    if (!Array.isArray(parsed))
      throw unreadableTarget(this.path, 'JSON', 'it does not hold an array of rows')
    return parsed as JsonObject[]
  }
  async count(): Promise<number> {
    return (await this.readRows()).length
  }
}

export const jsonDestination: DestinationEngineModule<FileTargetConfig> = {
  manifest: jsonManifest,
  create: (config, ctx) => new JsonDestination(config.path, ctx),
}
