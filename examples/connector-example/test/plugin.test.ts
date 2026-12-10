import { isPortaraPlugin, validateManifest } from '@portara-io/core'
import { describe, expect, it } from 'vitest'

import { manifest, portaraPlugin, validateBookshelfConfig } from '../src/index.js'

describe('portaraPlugin', () => {
  it('is a plugin the core contract accepts, with one source and a valid manifest', () => {
    expect(isPortaraPlugin(portaraPlugin)).toBe(true)
    expect(portaraPlugin.name).toBe('@portara-io/connector-example')
    expect(portaraPlugin.sources?.map((s) => s.manifest.id)).toEqual(['bookshelf'])
    const res = validateManifest(manifest)
    expect(res.ok, res.ok ? '' : JSON.stringify(res.errors)).toBe(true)
  })

  it('every manifest example validates against configSchema', () => {
    expect(manifest.examples.length).toBeGreaterThan(0)
    for (const example of manifest.examples) {
      const res = validateBookshelfConfig(example.config)
      expect(res.ok, res.ok ? '' : JSON.stringify(res.errors)).toBe(true)
    }
  })

  it('rejects a config with no token and one with an unknown option', () => {
    expect(validateBookshelfConfig({}).ok).toBe(false)
    expect(validateBookshelfConfig({ token: 't', pagesize: 10 }).ok).toBe(false)
  })
})
