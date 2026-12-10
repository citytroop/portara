import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { fixtures, portara } from './helpers.js'

interface Row {
  name: string
  version: string
  path: string
  status?: 'ok' | 'error'
  sources?: string[]
  destinations?: string[]
  errors?: { path: string; keyword: string; message: string }[]
}

/** apps/cli: its node_modules links the marked `@portara-io/plugin-fixture` and many unmarked packages. */
const cliDir = join(fixtures, '..', '..')
/** A folder whose node_modules holds `broken-marked`: the marker, and an apiVersion this tool does not support. */
const brokenDir = join(fixtures, 'plugins-broken')
const rows = (stdout: string): Row[] => JSON.parse(stdout) as Row[]

describe('portara plugins list', () => {
  it('plugins list finds the fixture plugin by marker and omits unmarked packages', async () => {
    const r = await portara(['plugins', 'list', '--json'], {}, cliDir)
    expect(r.code, r.stdout + r.stderr).toBe(0)
    const found = rows(r.stdout)
    expect(found).toContainEqual({
      name: '@portara-io/plugin-fixture',
      version: '0.0.0',
      path: join('node_modules', '@portara-io', 'plugin-fixture'),
    })
    // Found once, although the root node_modules links it too.
    expect(found.filter((p) => p.name === '@portara-io/plugin-fixture')).toHaveLength(1)
    const names = found.map((p) => p.name)
    expect(names).not.toContain('@portara-io/core')
    expect(names).not.toContain('commander')
  })

  it('plugins list --check reports engines and ok, exit 0', async () => {
    const r = await portara(['plugins', 'list', '--check', '--json'], {}, cliDir)
    expect(r.code, r.stdout + r.stderr).toBe(0)
    expect(rows(r.stdout).find((p) => p.name === '@portara-io/plugin-fixture')).toEqual({
      name: '@portara-io/plugin-fixture',
      version: '0.0.0',
      path: join('node_modules', '@portara-io', 'plugin-fixture'),
      status: 'ok',
      sources: ['fixture', 'fixture-auth'],
      destinations: ['memory'],
    })
    const human = await portara(['plugins', 'list', '--check'], {}, cliDir)
    expect(human.code).toBe(0)
    expect(human.stdout).toMatch(/@portara-io\/plugin-fixture\s+0\.0\.0\s+.*ok/)
  })

  it('plugins list --check reports an error row and exits 1 for a broken marked plugin', async () => {
    const r = await portara(['plugins', 'list', '--check', '--json'], {}, brokenDir)
    expect(r.code, r.stdout + r.stderr).toBe(1)
    const found = rows(r.stdout)
    const broken = found.find((p) => p.name === 'broken-marked')
    expect(broken).toMatchObject({
      version: '1.0.0',
      path: join('node_modules', 'broken-marked'),
      status: 'error',
    })
    expect(broken?.errors).toHaveLength(1)
    expect(broken?.errors?.[0]).toMatchObject({ path: '', keyword: 'plugin' })
    expect(broken?.errors?.[0]?.message).toContain('apiVersion 2')
    expect(broken?.sources).toBeUndefined()
    // One failure does not hide the others: the fixture plugin further up still loads.
    expect(found.find((p) => p.name === '@portara-io/plugin-fixture')?.status).toBe('ok')
    const human = await portara(['plugins', 'list', '--check'], {}, brokenDir)
    expect(human.code).toBe(1)
    expect(human.stdout).toContain('apiVersion 2')
  })

  it('plugins list without --check never runs plugin code', async () => {
    // broken-marked writes this file when imported: absent after a plain
    // listing, present once --check loads it.
    const marker = join(mkdtempSync(join(tmpdir(), 'portara-import-marker-')), 'imported')
    const env = { PORTARA_TEST_IMPORT_MARKER: marker }
    const r = await portara(['plugins', 'list', '--json'], env, brokenDir)
    expect(existsSync(marker)).toBe(false)
    expect(r.code, r.stdout + r.stderr).toBe(0)
    expect(rows(r.stdout).find((p) => p.name === 'broken-marked')).toEqual({
      name: 'broken-marked',
      version: '1.0.0',
      path: join('node_modules', 'broken-marked'),
    })
    const checked = await portara(['plugins', 'list', '--check', '--json'], env, brokenDir)
    expect(checked.code, checked.stdout + checked.stderr).toBe(1)
    expect(existsSync(marker)).toBe(true)
  })

  it('plugins list prints "(no plugins installed)" and exits 0 when none', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'portara-no-plugins-'))
    const r = await portara(['plugins', 'list'], {}, empty)
    expect(r.code, r.stdout + r.stderr).toBe(0)
    expect(r.stdout.trim()).toBe('(no plugins installed)')
    const j = await portara(['plugins', 'list', '--json'], {}, empty)
    expect(j.code).toBe(0)
    expect(JSON.parse(j.stdout)).toEqual([])
  })
})
