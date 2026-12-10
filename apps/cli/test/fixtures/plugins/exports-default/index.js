// Test fixture for the plugin loader (apps/cli/test/plugins-*.test.ts).
export const portaraPlugin = {
  apiVersion: 1,
  name: 'exports-default',
  version: '1.0.0',
  sources: [
    {
      manifest: {
        manifestVersion: 1,
        id: 'shared-id',
        kind: 'source',
        displayName: 'Test engine shared-id',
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
}
