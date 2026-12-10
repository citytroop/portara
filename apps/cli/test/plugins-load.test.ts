import { mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

import { builtinRegistry, loadPlugins } from '../src/plugins/load.js'
import { connectors, destinations } from '../src/registry.js'
import { fixtures } from './helpers.js'

const base = join(fixtures, 'plugins')

describe('builtinRegistry', () => {
  it('has no plugins and maps every id to builtin', () => {
    const r = builtinRegistry()
    expect(r.plugins).toEqual([])
    expect(r.connectors.map((c) => c.manifest.id)).toEqual(connectors.map((c) => c.manifest.id))
    expect(r.destinations.map((d) => d.manifest.id)).toEqual(destinations.map((d) => d.manifest.id))
    for (const c of connectors) expect(r.originOf('source', c.manifest.id)).toBe('builtin')
    for (const d of destinations) expect(r.originOf('destination', d.manifest.id)).toBe('builtin')
    expect(r.originOf('destination', 'xlsx')).toBeUndefined()
    expect(r.findConnector('csv')?.manifest.id).toBe('csv')
    expect(r.findDestination('postgres')?.manifest.id).toBe('postgres')
    expect(r.findConnector('nope')).toBeUndefined()
  })

  it('returns a fresh registry each time', () => {
    const a = builtinRegistry()
    a.connectors.pop()
    expect(builtinRegistry().connectors).toHaveLength(connectors.length)
  })
})

describe('loadPlugins', () => {
  it('loads the fixture plugin by name', async () => {
    const r = await loadPlugins(['@portara-io/plugin-fixture'], import.meta.dirname)
    expect(r.ok && r.registry.findConnector('fixture-auth')).toBeTruthy()
    expect(r.ok && r.registry.findDestination('memory')).toBeTruthy()
    expect(r.ok && r.registry.findConnector('csv')).toBeTruthy()
    expect(r.ok && r.registry.originOf('destination', 'memory')).toBe('@portara-io/plugin-fixture')
    expect(r.ok && r.registry.plugins).toEqual([
      {
        spec: '@portara-io/plugin-fixture',
        name: '@portara-io/plugin-fixture',
        version: expect.any(String),
        sources: ['fixture', 'fixture-auth'],
        destinations: ['memory'],
      },
    ])
  })

  it('loads a path with a space and a non-ASCII character', async () => {
    const r = await loadPlugins(['./with space é'], base)
    expect(r.ok && r.registry.originOf('source', 'with-space-src')).toBe('with-space')
  })

  it('loads several plugins in order', async () => {
    const r = await loadPlugins(['./main-only', 'plain'], base)
    expect(r.ok && r.registry.plugins.map((p) => p.name)).toEqual(['main-only', 'plain'])
  })

  it('loads a plugin with no lists and registers nothing', async () => {
    const before = builtinRegistry()
    const r = await loadPlugins(['./empty'], base)
    expect(r.ok && r.registry.plugins).toEqual([
      { spec: './empty', name: 'empty', version: '1.0.0', sources: [], destinations: [] },
    ])
    expect(r.ok && r.registry.connectors.length).toBe(before.connectors.length)
    expect(r.ok && r.registry.destinations.length).toBe(before.destinations.length)
  })

  it.each([
    ['./no-export', /portaraPlugin/],
    ['./wrong-api', /apiVersion 2.*supports 1/],
    ['./api-string', /has apiVersion "1", this tool supports 1;/],
    ['./bad-manifest', /sources\[0\] has an invalid manifest: \/id is required/],
    ['./dup-builtin', /source "csv" is already registered by builtin/],
    ['./dup-builtin-dest', /destination "csv" is already registered by builtin/],
    [
      './kind-mismatch',
      /sources\[0\] "kind-mismatch-dest" has kind "destination", but sources holds kind "source"/,
    ],
    ['./throws', /boom/],
    ['./nope', /package\.json/],
    ['not-installed-xyz', /npm install not-installed-xyz/],
  ])('%s fails with a /plugins/0 plugin issue', async (spec, re) => {
    const r = await loadPlugins([spec], base)
    expect(r).toMatchObject({
      ok: false,
      errors: [{ path: '/plugins/0', keyword: 'plugin', message: expect.stringMatching(re) }],
    })
    expect(!r.ok && r.errors[0]?.message).toContain(spec)
  })

  it('reports every failing spec, each at its own index', async () => {
    const r = await loadPlugins(['./no-export', './exports-import', './throws'], base)
    expect(!r.ok && r.errors.map((e) => e.path)).toEqual(['/plugins/0', '/plugins/2'])
  })

  it('reports a duplicate id between two plugins, naming both', async () => {
    const r = await loadPlugins(['./exports-import', './exports-default'], base)
    expect(!r.ok && r.errors).toHaveLength(1)
    expect(!r.ok && r.errors[0]).toMatchObject({
      path: '/plugins/1',
      message: expect.stringMatching(/"shared-id".*exports-import/),
    })
    expect(!r.ok && r.errors[0]?.message).toContain('./exports-default')
  })

  it('reports the same plugin listed by name and by path as a duplicate', async () => {
    const r = await loadPlugins(['plain', './node_modules/plain'], base)
    expect(!r.ok && r.errors).toHaveLength(1)
    expect(!r.ok && r.errors[0]).toMatchObject({ path: '/plugins/1', keyword: 'plugin' })
    expect(!r.ok && r.errors[0]?.message).toContain('"plain"')
    expect(!r.ok && r.errors[0]?.message).toContain('"./node_modules/plain"')
  })

  it('lets a source and a destination share one id, answering originOf per kind', async () => {
    const r = await loadPlugins(['./both-kinds'], base)
    expect(r.ok && r.registry.originOf('source', 'twin')).toBe('both-kinds')
    expect(r.ok && r.registry.originOf('destination', 'twin')).toBe('both-kinds')
    expect(r.ok && r.registry.plugins[0]).toMatchObject({
      sources: ['twin'],
      destinations: ['twin'],
    })
  })

  it('accepts a plugin destination whose id only a built-in source has', async () => {
    const r = await loadPlugins(['./dest-xlsx'], base)
    expect(r.ok && r.registry.originOf('destination', 'xlsx')).toBe('dest-xlsx')
    expect(r.ok && r.registry.originOf('source', 'xlsx')).toBe('builtin')
    expect(r.ok && r.registry.findDestination('xlsx')).toBeTruthy()
  })

  it('reports the same package reached through a symlink as a duplicate', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'portara-plugins-'))
    try {
      const real = join(base, 'main-only')
      await symlink(real, join(tmp, 'link'), 'dir')
      const byPath = relative(tmp, real)
      expect(byPath.startsWith('../')).toBe(true)
      const r = await loadPlugins([byPath, './link'], tmp)
      expect(!r.ok && r.errors).toHaveLength(1)
      expect(!r.ok && r.errors[0]).toMatchObject({ path: '/plugins/1', keyword: 'plugin' })
      expect(!r.ok && r.errors[0]?.message).toContain(`"${byPath}"`)
      expect(!r.ok && r.errors[0]?.message).toContain('"./link"')
      // The package check, not the engine-id check, must catch it.
      expect(!r.ok && r.errors[0]?.message).toMatch(/is the same package as/)
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  })

  it('uses an empty path with pathPrefix ""', async () => {
    const r = await loadPlugins(['./no-export', './throws'], base, { pathPrefix: '' })
    expect(!r.ok && r.errors.map((e) => e.path)).toEqual(['', ''])
  })

  it('looks a name up from cwd when baseDir has no match', async () => {
    const r = await loadPlugins(['plain'], join(base, '..', '..'), { cwd: base })
    expect(r.ok && r.registry.originOf('source', 'plain-src')).toBe('plain')
  })
})
