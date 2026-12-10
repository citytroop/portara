import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { resolvePlugin } from '../src/plugins/resolve.js'
import { fixtures } from './helpers.js'

const base = join(fixtures, 'plugins')

describe('resolvePlugin', () => {
  it.each([
    'exports-import',
    'exports-default',
    'exports-string',
    'exports-nested',
    'exports-node',
    'main-only',
  ])('finds the entry of ./%s', async (d) => {
    const r = await resolvePlugin(`./${d}`, base)
    expect(r).toMatchObject({ ok: true, value: { entry: join(base, d, 'index.js') } })
  })

  it('returns the spec, the directory and the parsed package.json', async () => {
    const r = await resolvePlugin('./main-only', base)
    expect(r).toMatchObject({
      ok: true,
      value: {
        spec: './main-only',
        dir: join(base, 'main-only'),
        packageJson: { name: 'main-only' },
      },
    })
  })

  it('reports a folder without package.json', async () => {
    expect(await resolvePlugin('./nope', base)).toMatchObject({
      ok: false,
      message: expect.stringContaining('package.json'),
    })
  })

  it('reports a package with no entry', async () => {
    expect(await resolvePlugin('./no-entry', base)).toMatchObject({
      ok: false,
      message: expect.stringContaining('entry'),
    })
  })

  it('walks node_modules upward for a plain and a scoped name', async () => {
    const deep = join(base, 'exports-import') // node_modules is one level up
    expect(await resolvePlugin('plain', deep)).toMatchObject({
      ok: true,
      value: { entry: join(base, 'node_modules', 'plain', 'index.js') },
    })
    expect(await resolvePlugin('@scope/named', deep)).toMatchObject({
      ok: true,
      value: { entry: join(base, 'node_modules', '@scope', 'named', 'index.js') },
    })
  })

  it('falls back to cwd when baseDir has no match', async () => {
    expect((await resolvePlugin('plain', tmpdir(), base)).ok).toBe(true)
  })

  it.each(['..', 'x/../../y', '@scope', 'a/b/c', '@scope/..', '.', '@/x', 'a\\b'])(
    'rejects %s as not a valid package name before any lookup',
    async (spec) => {
      const r = await resolvePlugin(spec, base, base)
      expect(r).toEqual({
        ok: false,
        message: expect.stringContaining(`plugin "${spec}" is not a valid package name or ./ path`),
      })
    },
  )

  it('reports a missing package with the install hint', async () => {
    const r = await resolvePlugin('not-installed-xyz', base)
    expect(r).toMatchObject({
      ok: false,
      message: expect.stringContaining('npm install not-installed-xyz'),
    })
  })

  it('does not fall back to main when exports has no matching condition, and names the conditions tried', async () => {
    const r = await resolvePlugin('./exports-nomatch', base)
    expect(r).toEqual({
      ok: false,
      message: expect.stringMatching(/"exports".*no match.*import.*node.*default/),
    })
  })

  it('hints at ./ when a bare name matches a local folder', async () => {
    const r = await resolvePlugin('main-only', base)
    expect(r).toEqual({
      ok: false,
      message: expect.stringContaining('(for a local folder write ./main-only)'),
    })
  })

  it('gives no ./ hint when no such folder exists', async () => {
    const r = await resolvePlugin('not-installed-xyz', base)
    expect(r).toMatchObject({ ok: false, message: expect.not.stringContaining('local folder') })
  })
})
