import { describe, expect, it } from 'vitest'

import {
  assertMergeKeys,
  columnKindOf,
  columnSchemaOf,
  DestinationConfigError,
  DestinationWriteError,
  KEY_COLUMN,
} from '../src/index.js'

describe('destination contract helpers', () => {
  it('KEY_COLUMN is _portara_key', () => expect(KEY_COLUMN).toBe('_portara_key'))
  it('columnKindOf maps every emitted schema shape', () => {
    expect(columnKindOf({ type: 'integer' })).toBe('integer')
    expect(columnKindOf({ type: 'string', format: 'date-time' })).toBe('timestamp')
    expect(columnKindOf({ type: ['object', 'array'] })).toBe('json')
    expect(columnKindOf({ type: 'weird' } as never)).toBe('string') // widest, never narrows
  })
  it('columnSchemaOf round-trips through columnKindOf', () => {
    for (const k of ['boolean', 'integer', 'number', 'string', 'timestamp', 'json'] as const)
      expect(columnKindOf(columnSchemaOf(k))).toBe(k)
  })
  it('assertMergeKeys accepts the two honest key shapes', () => {
    expect(() => assertMergeKeys({ mode: 'merge', keys: [KEY_COLUMN] })).not.toThrow()
    expect(() =>
      assertMergeKeys({ mode: 'merge', keys: ['invoice_no', 'booked_on'] }),
    ).not.toThrow()
    expect(() => assertMergeKeys({ mode: 'append' })).not.toThrow()
    expect(() => assertMergeKeys({ mode: 'replace' })).not.toThrow()
  })
  it('assertMergeKeys refuses KEY_COLUMN mixed with payload columns', () => {
    for (const keys of [
      [KEY_COLUMN, 'invoice_no'],
      ['invoice_no', KEY_COLUMN],
      [KEY_COLUMN, 'invoice_no', 'booked_on'],
    ]) {
      const call = (): void => {
        assertMergeKeys({ mode: 'merge', keys })
      }
      expect(call).toThrow(DestinationConfigError)
      expect(call).toThrow(/invoice_no/)
    }
  })
  it('DestinationWriteError defaults to terminal and carries scope', () => {
    const e = new DestinationWriteError('bad row', { scope: 'row' })
    expect(e.scope).toBe('row')
    expect(e.errorClass).toBe('terminal')
    expect(new DestinationConfigError('x')).toBeInstanceOf(Error)
  })
})
