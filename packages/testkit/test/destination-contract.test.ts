import { DestinationWriteError } from '@portara-io/core'
import { describe, expect, it } from 'vitest'

import { destinationContract, memoryDestination } from '../src/index.js'

destinationContract({ describe, it, expect: expect as never }, async () => {
  const d = memoryDestination({
    failOn: (r) => (typeof r.payload['n'] === 'string' ? 'bad n' : undefined),
  })
  return {
    create: async () => d,
    fetchAll: async () => [...(d.tables.get('t')?.values() ?? [])],
    stream: 't',
    poisonPayload: { n: 'not a number' },
    typed: true,
  }
})

/**
 * A destination whose errors come from another copy of `@portara-io/core`: the
 * same `name`, `code` and fields, but not an instance of this copy's
 * `DestinationWriteError`. The contract must accept it as production does.
 */
describe('a destination throwing foreign DestinationWriteErrors', () => {
  destinationContract({ describe, it, expect: expect as never }, async () => {
    const d = memoryDestination({
      failOn: (r) => (typeof r.payload['n'] === 'string' ? 'bad n' : undefined),
    })
    const writeBatch = d.writeBatch.bind(d)
    d.writeBatch = async (stream, rows, disposition) => {
      try {
        return await writeBatch(stream, rows, disposition)
      } catch (err) {
        if (!(err instanceof DestinationWriteError)) throw err
        throw Object.assign(new Error(err.message), {
          name: 'DestinationWriteError',
          code: 'destination-write',
          scope: err.scope,
          errorClass: 'terminal',
        })
      }
    }
    return {
      create: async () => d,
      fetchAll: async () => [...(d.tables.get('t')?.values() ?? [])],
      stream: 't',
      poisonPayload: { n: 'not a number' },
      typed: true,
    }
  })
})
