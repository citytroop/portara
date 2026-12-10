import { isPortaraPlugin, validateManifest } from '@portara-io/core'
import { makeEngineContext } from '@portara-io/testkit'
import { describe, expect, it } from 'vitest'

import { portaraPlugin } from '../src/index.js'

describe('portaraPlugin', () => {
  it('is a plugin the core contract accepts', () => {
    expect(isPortaraPlugin(portaraPlugin)).toBe(true)
    expect(portaraPlugin.name).toBe('@portara-io/plugin-fixture')
  })

  it('exposes engines whose manifests all validate', () => {
    const manifests = [...(portaraPlugin.sources ?? []), ...(portaraPlugin.destinations ?? [])].map(
      (m) => m.manifest,
    )
    for (const manifest of manifests) {
      const res = validateManifest(manifest)
      expect(res.ok, res.ok ? '' : JSON.stringify(res.errors)).toBe(true)
    }
  })

  it('lists exactly the fixture sources and the memory destination', () => {
    expect(portaraPlugin.sources?.map((s) => s.manifest.id)).toEqual(['fixture', 'fixture-auth'])
    expect(portaraPlugin.destinations?.map((d) => d.manifest.id)).toEqual(['memory'])
  })

  it('creates a memory destination connector', async () => {
    const [dest] = portaraPlugin.destinations ?? []
    const connector = await dest?.create({}, makeEngineContext())
    expect(typeof connector?.writeBatch).toBe('function')
  })
})
