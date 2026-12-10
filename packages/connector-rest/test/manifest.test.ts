import type { JsonSchema } from '@portara-io/core'

import { validateManifest } from '@portara-io/core'
import { describe, expect, it } from 'vitest'

import { validateRestConfig } from '../src/config.js'
import { configSchema, manifest } from '../src/manifest.js'

/**
 * Walks a JSON Schema through `properties`, `items` and `oneOf` branches and
 * collects the JSON-pointer path of every leaf property (a schema with a
 * `type`, `const` or `enum`) that has no non-empty `description` — except the
 * `strategy` discriminator const each oneOf branch carries.
 */
function collectUndescribedLeaves(schema: JsonSchema, path: string, out: string[]): void {
  const properties = schema['properties']
  if (properties && typeof properties === 'object' && !Array.isArray(properties)) {
    for (const [key, raw] of Object.entries(properties as Record<string, unknown>)) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
      const sub = raw as JsonSchema
      const subPath = `${path}/${key}`
      const isStrategyConst = key === 'strategy' && 'const' in sub
      const isLeaf = 'type' in sub || 'const' in sub || 'enum' in sub
      if (isLeaf && !isStrategyConst) {
        const description = sub['description']
        if (typeof description !== 'string' || description.trim() === '') out.push(subPath)
      }
      collectUndescribedLeaves(sub, subPath, out)
    }
  }
  const items = schema['items']
  if (items && typeof items === 'object' && !Array.isArray(items)) {
    collectUndescribedLeaves(items as JsonSchema, `${path}/items`, out)
  }
  const oneOf = schema['oneOf']
  if (Array.isArray(oneOf)) {
    oneOf.forEach((branch, i) => {
      if (branch && typeof branch === 'object' && !Array.isArray(branch)) {
        collectUndescribedLeaves(branch as JsonSchema, `${path}/oneOf[${i}]`, out)
      }
    })
  }
}

describe('rest manifest', () => {
  it('validates against connector-manifest.schema.json', () => {
    const res = validateManifest(manifest)
    expect(res.ok, res.ok ? '' : JSON.stringify(res.errors)).toBe(true)
  })
  it('enumerates the M1 strategy catalog', () => {
    expect(manifest.strategies?.['auth']?.map((s) => s.id)).toEqual([
      'none',
      'api-key',
      'bearer',
      'signed-bearer',
      'oauth2-client-credentials',
      'jwt-rs256',
    ])
    expect(manifest.strategies?.['pagination']?.map((s) => s.id)).toEqual([
      'none',
      'page',
      'offset',
      'cursor',
      'continuation-key',
      'last-record',
    ])
  })
  it('every example validates against configSchema', () => {
    for (const ex of manifest.examples) {
      const res = validateRestConfig(ex.config)
      expect(res.ok, `${ex.title}: ${res.ok ? '' : JSON.stringify(res.errors)}`).toBe(true)
    }
  })
  it('rejects an unknown auth strategy with a JSON-pointer path', () => {
    const res = validateRestConfig({
      baseUrl: 'https://x',
      auth: { strategy: 'magic' },
      streams: [{ name: 'a', request: { path: '/a' } }],
    })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.errors.map((e) => e.path)).toContain('/auth/strategy')
  })
  it('every leaf property in configSchema has a description', () => {
    const missing: string[] = []
    collectUndescribedLeaves(configSchema, '', missing)
    expect(missing, `missing description at: ${missing.join(', ')}`).toEqual([])
  })
})

describe('M3 interview metadata', () => {
  it('interface api; secrets and column hints on the right leaves', () => {
    expect(manifest.interface).toBe('api')
    const auth =
      (manifest.strategies as Record<string, { id: string; paramsSchema: JsonSchema }[]>)['auth'] ??
      []
    const param = (id: string, name: string): JsonSchema =>
      (auth.find((s) => s.id === id)?.paramsSchema['properties'] as Record<string, JsonSchema>)[
        name
      ] as JsonSchema
    expect(param('api-key', 'value')).toMatchObject({ 'x-portara': { ask: 'secret' } })
    expect(param('bearer', 'token')).toMatchObject({ 'x-portara': { ask: 'secret' } })
    expect(param('oauth2-client-credentials', 'clientSecret')).toMatchObject({
      'x-portara': { ask: 'secret' },
    })
    expect(param('jwt-rs256', 'privateKey')).toMatchObject({ 'x-portara': { ask: 'secret' } })
    const props = manifest.configSchema['properties'] as Record<string, JsonSchema>
    const stream = ((props['streams'] as JsonSchema)['items'] as JsonSchema)[
      'properties'
    ] as Record<string, JsonSchema>
    expect(stream['keyFields']).toMatchObject({ 'x-portara': { ask: 'columns' } })
    expect(stream['cursorField']).toMatchObject({ 'x-portara': { ask: 'column' } })
    expect(
      ((props['incremental'] as JsonSchema)['properties'] as Record<string, JsonSchema>)[
        'cursorField'
      ],
    ).toMatchObject({ 'x-portara': { ask: 'column' } })
    expect(validateManifest(manifest).ok).toBe(true)
  })
})
