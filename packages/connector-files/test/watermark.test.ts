import { describe, expect, it } from 'vitest'

import type { FileRef } from '../src/plan.js'

import { Watermark } from '../src/files/watermark.js'

const f = (name: string, hash: string): FileRef => ({
  name,
  path: `/x/${name}`,
  size: 1,
  mtime: '2026-01-01T00:00:00.000Z',
  hash,
})

describe('Watermark', () => {
  it('starts empty and lists consumed files sorted by name', () => {
    const w = Watermark.fromCursor(undefined)
    expect(w.toCursor()).toEqual({ kind: 'file-watermark', value: [] })
    w.add(f('b.csv', 'hb'))
    w.add(f('a.csv', 'ha'))
    expect(w.toCursor()).toEqual({
      kind: 'file-watermark',
      value: [
        { name: 'a.csv', size: 1, mtime: '2026-01-01T00:00:00.000Z', hash: 'ha' },
        { name: 'b.csv', size: 1, mtime: '2026-01-01T00:00:00.000Z', hash: 'hb' },
      ],
    })
  })
  it('skips by name and hash, not mtime; a new hash under a known name is not skipped', () => {
    const w = Watermark.fromCursor({
      kind: 'file-watermark',
      value: [{ name: 'a.csv', size: 1, mtime: '2020-01-01T00:00:00.000Z', hash: 'ha' }],
    })
    expect(w.has(f('a.csv', 'ha'))).toBe(true)
    expect(w.has(f('a.csv', 'h2'))).toBe(false)
    expect(w.has(f('c.csv', 'ha'))).toBe(false)
  })
  it('keeps incoming entries, replaces a re-read file, ignores other cursor kinds', () => {
    const w = Watermark.fromCursor({
      kind: 'file-watermark',
      value: [{ name: 'a.csv', size: 1, mtime: 'm', hash: 'ha' }],
    })
    w.add(f('a.csv', 'h2'))
    expect(w.toCursor().value).toEqual([
      { name: 'a.csv', size: 1, mtime: '2026-01-01T00:00:00.000Z', hash: 'h2' },
    ])
    expect(Watermark.fromCursor({ kind: 'timestamp', value: '2026' }).toCursor().value).toEqual([])
  })
})
