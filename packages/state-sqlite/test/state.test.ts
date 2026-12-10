import { existsSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'

import { openStateStore, portaraDirFor, STATE_SCHEMA_VERSION } from '../src/index.js'

let dir: string
beforeEach(async () => {
  dir = join(await mkdtemp(join(tmpdir(), 'portara-state-')), '.portara')
})

describe('portaraDirFor', () => {
  it('is the project-local .portara directory', () => {
    expect(portaraDirFor('/work/project')).toBe('/work/project/.portara')
  })
})

describe('openStateStore', () => {
  it('creates <dir>/state.db with WAL journaling and the schema version', () => {
    const store = openStateStore(dir)
    try {
      expect(store.path).toBe(join(dir, 'state.db'))
      expect(existsSync(store.path)).toBe(true)
      expect(store.schemaVersion).toBe(STATE_SCHEMA_VERSION)
      expect(store.meta('schema_version')).toBe(String(STATE_SCHEMA_VERSION))
      expect(store.meta('created_at')).toMatch(/^\d{4}-\d{2}-\d{2}T/)
      expect(store.db.pragma('journal_mode', { simple: true })).toBe('wal')
    } finally {
      store.close()
    }
  })

  it('reopens an existing store without changing it', () => {
    const first = openStateStore(dir)
    const createdAt = first.meta('created_at')
    first.close()
    const second = openStateStore(dir)
    try {
      expect(second.meta('created_at')).toBe(createdAt)
      expect(second.schemaVersion).toBe(STATE_SCHEMA_VERSION)
    } finally {
      second.close()
    }
  })

  it('refuses a store from a newer schema version', () => {
    const store = openStateStore(dir)
    store.db.prepare(`UPDATE meta SET value = ? WHERE key = 'schema_version'`).run('999')
    store.close()
    expect(() => openStateStore(dir)).toThrow(/schema version 999/)
  })
})
