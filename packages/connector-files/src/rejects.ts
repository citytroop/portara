import { RejectsWriter as CoreRejectsWriter, type JsonValue } from '@portara-io/core'

import type { ParseFailure } from './errors.js'

/**
 * `<workDir>/rejects/<runId>/<streamId>.ndjson`, one
 * `{ file, row, column?, reason, raw }` per line; created on first write.
 * The file engine's line shape over `@portara-io/core`'s writer.
 */
export class RejectsWriter {
  private readonly writer: CoreRejectsWriter

  constructor(workDir: string, runId: string, streamId: string) {
    this.writer = new CoreRejectsWriter(workDir, runId, streamId)
  }

  get path(): string {
    return this.writer.path
  }

  async write(f: ParseFailure, raw: JsonValue): Promise<void> {
    await this.writer.write({
      file: f.file,
      row: f.row,
      ...(f.column === undefined ? {} : { column: f.column }),
      reason: f.reason,
      raw,
    })
  }

  async close(): Promise<void> {
    await this.writer.close()
  }
}
