import { describe, expect, it } from 'vitest'

import { isPortaraPlugin, PLUGIN_API_VERSION } from '../src/index.js'

describe('isPortaraPlugin', () => {
  it('exposes the plugin api version', () => {
    expect(PLUGIN_API_VERSION).toBe(1)
  })

  it('accepts a minimal plugin', () => {
    expect(isPortaraPlugin({ apiVersion: 1, name: 'p', version: '1.0.0' })).toBe(true)
  })

  it('accepts a plugin with engine arrays', () => {
    expect(
      isPortaraPlugin({ apiVersion: 1, name: 'p', version: '1', sources: [], destinations: [] }),
    ).toBe(true)
  })

  it.each([
    null,
    'x',
    {},
    { apiVersion: 2, name: 'p', version: '1' },
    { apiVersion: 1, name: '', version: '1' },
    { apiVersion: 1, name: 'p' },
    { apiVersion: 1, name: 'p', version: '1', sources: {} },
    { apiVersion: 1, name: 'p', version: '1', destinations: 'x' },
  ])('rejects %j', (v) => {
    expect(isPortaraPlugin(v)).toBe(false)
  })
})
