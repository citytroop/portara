// Test fixture for `portara auth status` (apps/cli/test/auth.test.ts): a source
// whose auth flow reports whatever status `<workDir>/auth/<sourceId>.json` holds,
// so the CLI's handling of each state (`expiring`, instructions, detail) is
// testable without a real consent flow.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

export const portaraPlugin = {
  apiVersion: 1,
  name: 'auth-states',
  version: '1.0.0',
  sources: [
    {
      manifest: {
        manifestVersion: 1,
        id: 'auth-states',
        kind: 'source',
        displayName: 'Test engine auth-states',
        version: '1.0.0',
        configSchema: { type: 'object' },
        capabilities: { incremental: false, cursorKinds: [], declaredSchema: false },
        examples: [{ title: 'empty', config: {} }],
      },
      auth: {
        run: () => {
          throw new Error('not used in tests')
        },
        status: async (_config, ctx) => {
          try {
            return JSON.parse(
              await readFile(join(ctx.workDir, 'auth', `${ctx.sourceId}.json`), 'utf8'),
            )
          } catch {
            return { state: 'missing' }
          }
        },
      },
      create: () => {
        throw new Error('not used in tests')
      },
    },
  ],
}
