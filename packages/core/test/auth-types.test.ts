import { describe, expect, it } from 'vitest'

import type {
  AuthFlow,
  ConnectorManifest,
  EngineContext,
  SourceEngine,
  SourceEngineModule,
} from '../src/index.js'

interface Config {
  url: string
}

const manifest: ConnectorManifest = {
  manifestVersion: 1,
  id: 'fixture',
  kind: 'source',
  displayName: 'Fixture',
  version: '0.0.0',
  configSchema: { type: 'object' },
  capabilities: { incremental: false, cursorKinds: ['none'], declaredSchema: false },
  examples: [],
}

async function* noBatches(): AsyncGenerator<never> {
  // A fixture with nothing to yield; still a valid AsyncIterable<SourceBatch>.
  yield* []
}

const create = (_config: Config, _ctx: EngineContext): SourceEngine => ({
  discover: async () => [],
  read: () => noBatches(),
})

// Compiles without `auth`: `auth` is optional on SourceEngineModule.
const withoutAuth: SourceEngineModule<Config> = { manifest, create }

const authFlow: AuthFlow<Config> = {
  run: async () => ({ state: 'valid' }),
  status: async () => ({ state: 'valid' }),
}

// Compiles with `auth`: an AuthFlow<Config> is assignable to SourceEngineModule<Config>['auth'].
const withAuth: SourceEngineModule<Config> = { manifest, create, auth: authFlow }

describe('SourceEngineModule.auth', () => {
  it('a module without auth has auth undefined', () => {
    expect(withoutAuth.auth).toBeUndefined()
  })

  it('a module with auth exposes auth.run/auth.status as functions', () => {
    expect(typeof withAuth.auth?.run).toBe('function')
    expect(typeof withAuth.auth?.status).toBe('function')
  })
})
