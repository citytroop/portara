import { describe, expect, it } from 'vitest'

import { contentHashKey, KeyComputer, naturalKey } from '../src/index.js'

describe('KeyComputer', () => {
  it('natural keys ignore the partition', () => {
    const k = new KeyComputer({ kind: 'natural', fields: ['id'] }, 's')
    expect(k.keyFor({ id: 1 }, 'a')).toBe(naturalKey({ id: 1 }, 's', ['id']))
    expect(k.keyFor({ id: 1 }, 'b')).toBe(naturalKey({ id: 1 }, 's', ['id']))
  })

  it('content-hash keys number exact repeats per partition, from 0', () => {
    const k = new KeyComputer({ kind: 'content-hash' }, 's')
    const row = { a: 1 }
    expect(k.keyFor(row, 'p1')).toBe(contentHashKey(row, 's', 0))
    expect(k.keyFor(row, 'p1')).toBe(contentHashKey(row, 's', 1))
    // A new partition restarts the counter.
    expect(k.keyFor(row, 'p2')).toBe(contentHashKey(row, 's', 0))
  })

  it('custom strategies get the partition and the occurrence function', () => {
    const k = new KeyComputer(
      {
        kind: 'custom',
        keyFor: (p, part, occ) => `${part}:${String(p['x'])}:${occ('base')}`,
      },
      's',
    )
    expect(k.keyFor({ x: 'v' }, 'f1')).toBe('f1:v:0')
    expect(k.keyFor({ x: 'v' }, 'f1')).toBe('f1:v:1')
  })
})
