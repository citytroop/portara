import { type FileHandle, mkdir, open } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import type { JsonObject } from './types/json.js'

/**
 * An engine's rejects file: `<workDir>/rejects/<runId>/<streamId>.ndjson`, one JSON object per
 * line (its shape is the engine's), appended to; created on first write.
 */
export class RejectsWriter {
  readonly path: string
  private handle: FileHandle | undefined

  constructor(workDir: string, runId: string, streamId: string) {
    this.path = join(workDir, 'rejects', runId, `${streamId}.ndjson`)
  }

  async write(line: JsonObject): Promise<void> {
    if (this.handle === undefined) {
      // Rejects hold raw source rows: owner-only, like `auth/` sessions (specs/staging-format.md).
      await mkdir(dirname(this.path), { recursive: true, mode: 0o700 })
      this.handle = await open(this.path, 'a', 0o600)
    }
    await this.handle.write(JSON.stringify(line) + '\n')
  }

  async close(): Promise<void> {
    await this.handle?.close()
    this.handle = undefined
  }
}
