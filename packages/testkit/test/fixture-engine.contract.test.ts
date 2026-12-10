import { describe, expect, it } from 'vitest'

import { type FixtureEngineConfig, fixtureEngine, sourceEngineContract } from '../src/index.js'

const config: FixtureEngineConfig = {
  batchSize: 2,
  streams: [
    {
      name: 'customers',
      keyFields: ['id'],
      cursorField: 'updated_at',
      rows: [
        { id: 1, name: 'Alice', updated_at: '2026-01-01T00:00:00Z' },
        { id: 2, name: 'Bob', updated_at: '2026-01-02T00:00:00Z' },
        { id: 3, name: 'Carol', updated_at: '2026-01-03T00:00:00Z' },
        { id: 4, name: 'Dan', updated_at: '2026-01-04T00:00:00Z' },
        { id: 5, name: 'Eve', updated_at: '2026-01-05T00:00:00Z' },
      ],
    },
    {
      name: 'notes',
      rows: [{ text: 'a' }, { text: 'b' }, { text: 'a' }],
    },
    {
      // Content-hash keys with exact repeats on an incremental stream: the
      // occurrence counter must restart identically after a resume.
      name: 'events',
      cursorField: 'ts',
      rows: [
        { ts: 1, kind: 'ping' },
        { ts: 2, kind: 'ping' },
        { ts: 2, kind: 'ping' },
        { ts: 3, kind: 'pong' },
        { ts: 3, kind: 'pong' },
        { ts: 3, kind: 'pong' },
      ],
    },
  ],
}

// The shared suite every source engine must pass. Running it here proves the
// fixture engine is a valid reference implementation of the contract.
sourceEngineContract({ describe, it, expect }, () => ({
  module: fixtureEngine,
  config,
  expectedStreams: ['customers', 'notes', 'events'],
}))
