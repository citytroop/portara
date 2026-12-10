// Test fixture for the plugin loader (apps/cli/test/plugins-*.test.ts).
export const portaraPlugin = {
  apiVersion: 1,
  name: 'both-kinds',
  version: '1.0.0',
  sources: [
    {
      manifest: {
        manifestVersion: 1,
        id: 'twin',
        kind: 'source',
        displayName: 'Test engine twin',
        version: '1.0.0',
        configSchema: { type: 'object' },
        capabilities: {
          incremental: false,
          cursorKinds: [],
          declaredSchema: false,
        },
        examples: [{ title: 'empty', config: {} }],
      },
      create: () => {
        throw new Error('not used in tests')
      },
    },
  ],
  destinations: [
    {
      manifest: {
        manifestVersion: 1,
        id: 'twin',
        kind: 'destination',
        displayName: 'Test engine twin',
        version: '1.0.0',
        configSchema: { type: 'object' },
        capabilities: {
          incremental: false,
          cursorKinds: [],
          declaredSchema: false,
          merge: true,
          managedDdl: false,
          writeModes: ['append'],
        },
        examples: [{ title: 'empty', config: {} }],
      },
      create: () => {
        throw new Error('not used in tests')
      },
    },
  ],
}
