import {
  type ConnectorManifest,
  type DestinationEngineModule,
  PLUGIN_API_VERSION,
  type PortaraPlugin,
} from '@portara-io/core'
import { fixtureAuthEngine, fixtureEngine, memoryDestination } from '@portara-io/testkit'
import { createRequire } from 'node:module'

const { version } = createRequire(import.meta.url)('../package.json') as { version: string }

const memoryManifest: ConnectorManifest = {
  manifestVersion: 1,
  id: 'memory',
  kind: 'destination',
  displayName: 'In-memory destination',
  version,
  description:
    'Records rows in process memory and discards them at exit. For exercising plugin loading; it persists nothing.',
  interface: 'file',
  configSchema: {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    additionalProperties: false,
    properties: {},
  },
  capabilities: {
    incremental: false,
    cursorKinds: [],
    declaredSchema: false,
    merge: true,
    managedDdl: false,
    writeModes: ['append', 'merge', 'replace'],
  },
  examples: [{ title: 'Record the stream in memory', config: {} }],
}

const memoryModule: DestinationEngineModule<Record<string, never>> = {
  manifest: memoryManifest,
  create: () => memoryDestination(),
}

export const portaraPlugin: PortaraPlugin = {
  apiVersion: PLUGIN_API_VERSION,
  name: '@portara-io/plugin-fixture',
  version,
  sources: [fixtureEngine, fixtureAuthEngine],
  destinations: [memoryModule],
}

export default portaraPlugin
