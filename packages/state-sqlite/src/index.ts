import Database from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * M0 skeleton of the project-local state store (`.portara/state.db`).
 * The full schema (runs, cursors, load_packages, batches, row_exceptions,
 * llm_cache) and the one-transaction staging rule arrive with the binder (M4).
 * See specs/staging-format.md for the `.portara/` layout.
 */
export const STATE_SCHEMA_VERSION = 1

/** The `.portara/` directory for a project, like `.git/`. */
export function portaraDirFor(cwd: string): string {
  return join(cwd, '.portara')
}

export interface StateStore {
  /** Absolute path of state.db. */
  readonly path: string
  readonly db: Database.Database
  readonly schemaVersion: number
  /** Read a key from the `meta` table. */
  meta(key: string): string | undefined
  close(): void
}

/** Open (creating if needed) `<portaraDir>/state.db` with WAL journaling. */
export function openStateStore(portaraDir: string, now: () => Date = () => new Date()): StateStore {
  mkdirSync(portaraDir, { recursive: true })
  const path = join(portaraDir, 'state.db')
  const db = new Database(path)
  db.pragma('journal_mode = WAL')
  db.exec(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`)

  const read = db.prepare<[string], string>('SELECT value FROM meta WHERE key = ?').pluck()
  const existing = read.get('schema_version')
  if (existing === undefined) {
    const insert = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)')
    db.transaction(() => {
      insert.run('schema_version', String(STATE_SCHEMA_VERSION))
      insert.run('created_at', now().toISOString())
    })()
  } else if (Number(existing) > STATE_SCHEMA_VERSION) {
    db.close()
    throw new Error(
      `${path}: schema version ${existing} is newer than this Portara supports (${STATE_SCHEMA_VERSION}); upgrade Portara`,
    )
  }

  return {
    path,
    db,
    schemaVersion: Number(existing ?? STATE_SCHEMA_VERSION),
    meta: (key) => read.get(key),
    close: () => db.close(),
  }
}
