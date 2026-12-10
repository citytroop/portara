import { describe, expect, it } from 'vitest'

import { ConfigError, FileAccessError, FileParseError, RejectLimitError } from '../src/errors.js'

describe('errors', () => {
  it('name each class for the CLI to classify by name', () => {
    expect(new FileAccessError('./x.csv', 'no file matches').name).toBe('FileAccessError')
    expect(new ConfigError('bad').name).toBe('ConfigError')
    expect(new RejectLimitError(101, 100).name).toBe('RejectLimitError')
    const e = new FileParseError({
      file: 'a.csv',
      row: 12,
      column: 'amount',
      reason: 'not a decimal',
    })
    expect(e.name).toBe('FileParseError')
    expect(e.message).toBe('a.csv row 12 column "amount": not a decimal')
    expect(e.row).toBe(12)
  })
  it('FileParseError without a column omits it from the message', () => {
    expect(new FileParseError({ file: 'a.csv', row: 3, reason: 'short row' }).message).toBe(
      'a.csv row 3: short row',
    )
  })
})
