// Test fixture for the plugin loader (apps/cli/test/plugins-*.test.ts).
export const portaraPlugin = {
  apiVersion: 1,
  name: 'exports-node',
  version: '1.0.0',
  sources: [
    {
      manifest: {
        manifestVersion: 1,
        id: 'exports-node-src',
        kind: 'source',
        displayName: 'Test engine exports-node-src',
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
