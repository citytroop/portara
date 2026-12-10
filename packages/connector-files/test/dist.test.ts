import type { ConnectorManifest } from '@portara-io/core'

import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * The bundle is what consumers import, and it is not what the other tests
 * exercise: tsdown inlines every module into `dist/index.js`, so a path
 * resolved relative to `import.meta.url` in a nested source file points
 * somewhere else once bundled. Importing the built file catches that.
 */
const dist = new URL('../dist/index.js', import.meta.url)

describe('built bundle', () => {
  it('imports and reports the manifest', async () => {
    expect(
      existsSync(fileURLToPath(dist)),
      'dist/index.js is missing — run `pnpm build` before `pnpm test`',
    ).toBe(true)
    const mod = (await import(dist.href)) as {
      csvEngine: { manifest: ConnectorManifest }
      xlsxEngine: { manifest: ConnectorManifest }
      jsonEngine: { manifest: ConnectorManifest }
    }
    for (const [m, id] of [
      [mod.csvEngine, 'csv'],
      [mod.xlsxEngine, 'xlsx'],
      [mod.jsonEngine, 'json'],
    ] as const) {
      expect(m.manifest.id).toBe(id)
      expect(typeof m.manifest.version).toBe('string')
      expect(m.manifest.version.length).toBeGreaterThan(0)
    }
  })
})
