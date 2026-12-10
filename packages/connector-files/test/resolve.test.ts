import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { defaultFileDeps, resolveFiles } from '../src/files/resolve.js'

function dir(): string {
  return mkdtempSync(join(tmpdir(), 'portara-files-'))
}

describe('resolveFiles', () => {
  it('expands a glob, sorts by name and fingerprints each file', async () => {
    const d = dir()
    writeFileSync(join(d, 'b.csv'), 'x\n')
    writeFileSync(join(d, 'a.csv'), 'y\n')
    const files = await resolveFiles('*.csv', { ...defaultFileDeps(), cwd: () => d })
    expect(files.map((f) => f.name)).toEqual(['a.csv', 'b.csv'])
    expect(files[0]?.size).toBe(2)
    expect(files[0]?.hash).toMatch(/^[0-9a-f]{64}$/)
    expect(files[0]?.path).toBe(join(d, 'a.csv'))
  })
  it('reads a plain path too', async () => {
    const d = dir()
    writeFileSync(join(d, 'one.csv'), 'x\n')
    const files = await resolveFiles('one.csv', { ...defaultFileDeps(), cwd: () => d })
    expect(files.map((f) => f.name)).toEqual(['one.csv'])
  })
  it('resolve: no match is FileAccessError', async () => {
    const d = dir()
    await expect(
      resolveFiles('*.csv', { ...defaultFileDeps(), cwd: () => d }),
    ).rejects.toMatchObject({ name: 'FileAccessError' })
  })
})
