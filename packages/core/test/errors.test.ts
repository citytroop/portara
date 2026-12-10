import { describe, expect, it } from 'vitest'

import {
  DestinationConfigError,
  DestinationWriteError,
  ERROR_CODES,
  errorCode,
} from '../src/index.js'

describe('errorCode', () => {
  it('reads the code of core destination errors', () => {
    expect(errorCode(new DestinationConfigError('x'))).toBe('destination-config')
    expect(errorCode(new DestinationWriteError('x', { scope: 'row' }))).toBe('destination-write')
  })

  it('exposes the codes as constants', () => {
    expect(ERROR_CODES).toEqual({
      destinationConfig: 'destination-config',
      destinationWrite: 'destination-write',
    })
  })

  it('keeps the error names', () => {
    expect(new DestinationConfigError('x').name).toBe('DestinationConfigError')
    expect(new DestinationWriteError('x', { scope: 'run' }).name).toBe('DestinationWriteError')
  })

  it('reads a code from a foreign object with the same shape', () => {
    expect(errorCode(Object.assign(new Error('x'), { code: 'destination-write' }))).toBe(
      'destination-write',
    )
  })

  it.each([undefined, null, 'x', new Error('x'), { code: 5 }])('returns undefined for %j', (v) => {
    expect(errorCode(v)).toBeUndefined()
  })
})
