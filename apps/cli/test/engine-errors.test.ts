import { describe, expect, it } from 'vitest'

import { classifyEngineError } from '../src/engine-errors.js'
import { EXIT } from '../src/exit-codes.js'

const named = (name: string): Error => Object.assign(new Error('boom'), { name })

describe('classifyEngineError for file engines', () => {
  it('maps FileAccessError to usage/io, parse and reject-limit errors to extraction', () => {
    expect(classifyEngineError(named('FileAccessError'))).toMatchObject({
      code: EXIT.USAGE,
      issue: { keyword: 'io' },
    })
    expect(classifyEngineError(named('FileParseError'))).toMatchObject({
      code: EXIT.ERROR,
      issue: { keyword: 'extraction' },
    })
    expect(classifyEngineError(named('RejectLimitError'))).toMatchObject({
      code: EXIT.ERROR,
      issue: { keyword: 'extraction' },
    })
  })
})

describe('classifyEngineError for sql sources', () => {
  it('maps SqlSourceReadError to extraction (exit 1)', () => {
    expect(classifyEngineError(named('SqlSourceReadError'))).toMatchObject({
      code: EXIT.ERROR,
      issue: { keyword: 'extraction' },
    })
  })
})
