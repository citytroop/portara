// Test fixture for the plugin loader (apps/cli/test/plugins-*.test.ts).
export const portaraPlugin = {
  apiVersion: 1,
  name: 'dest-xlsx',
  version: '1.0.0',
  destinations: [
    {
      manifest: {
        manifestVersion: 1,
        id: 'xlsx',
        kind: 'destination',
        displayName: 'Test engine xlsx',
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
