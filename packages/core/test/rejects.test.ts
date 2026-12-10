import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { RejectsWriter } from '../src/index.js'

describe('RejectsWriter', () => {
  let dir = ''
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'portara-rejects-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('appends one JSON object per line at <workDir>/rejects/<runId>/<streamId>.ndjson', async () => {
    const w = new RejectsWriter(dir, 'run-1', 'orders')
    expect(w.path).toBe(join(dir, 'rejects', 'run-1', 'orders.ndjson'))
    await w.write({ stream: 'orders', reason: 'bad', raw: { id: 1 } })
    await w.write({ stream: 'orders', reason: 'worse', raw: { id: 2 } })
    await w.close()
    const lines = (await readFile(w.path, 'utf8')).trimEnd().split('\n')
    expect(lines.map((l) => JSON.parse(l) as unknown)).toEqual([
      { stream: 'orders', reason: 'bad', raw: { id: 1 } },
      { stream: 'orders', reason: 'worse', raw: { id: 2 } },
    ])
    // A second writer on the same path appends rather than truncating.
    const again = new RejectsWriter(dir, 'run-1', 'orders')
    await again.write({ reason: 'third' })
    await again.close()
    expect((await readFile(w.path, 'utf8')).trimEnd().split('\n')).toHaveLength(3)
  })

  it('the file and its run directory are owner-only: rejects hold raw source rows', async () => {
    const w = new RejectsWriter(dir, 'run-1', 'orders')
    await w.write({ stream: 'orders', reason: 'bad', raw: { iban: 'GR16...' } })
    await w.close()
    expect((await stat(w.path)).mode & 0o777).toBe(0o600)
    expect((await stat(dirname(w.path))).mode & 0o777).toBe(0o700)
  })

  it('creates nothing until the first write', async () => {
    const w = new RejectsWriter(dir, 'run-1', 'orders')
    await w.close()
    await expect(readFile(w.path, 'utf8')).rejects.toThrow(/ENOENT/)
  })
})
