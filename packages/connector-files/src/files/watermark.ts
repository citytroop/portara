import type { Cursor, JsonObject } from '@portara-io/core'

import type { FileRef } from '../plan.js'

interface Entry {
  name: string
  size: number
  mtime: string
  hash: string
}

const isEntry = (v: unknown): v is Entry =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as Entry).name === 'string' &&
  typeof (v as Entry).hash === 'string' &&
  typeof (v as Entry).size === 'number' &&
  typeof (v as Entry).mtime === 'string'

/**
 * The `file-watermark` cursor: every file fully consumed so far, by name and
 * content hash. `mtime` rides along for humans; only the hash decides whether a
 * file is new (specs/engine-contract.md).
 */
export class Watermark {
  private readonly entries = new Map<string, Entry>()

  static fromCursor(cursor: Cursor | undefined): Watermark {
    const w = new Watermark()
    if (cursor?.kind === 'file-watermark' && Array.isArray(cursor.value)) {
      for (const e of cursor.value) {
        if (isEntry(e))
          w.entries.set(e.name, { name: e.name, size: e.size, mtime: e.mtime, hash: e.hash })
      }
    }
    return w
  }

  has(file: FileRef): boolean {
    return this.entries.get(file.name)?.hash === file.hash
  }

  add(file: FileRef): void {
    this.entries.set(file.name, {
      name: file.name,
      size: file.size,
      mtime: file.mtime,
      hash: file.hash,
    })
  }

  toCursor(): Cursor {
    const value = [...this.entries.values()]
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map((e): JsonObject => ({ name: e.name, size: e.size, mtime: e.mtime, hash: e.hash }))
    return { kind: 'file-watermark', value }
  }
}
