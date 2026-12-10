import type { JsonSchema } from '@portara-io/core'

import { validateManifest } from '@portara-io/core'
import { describe, expect, it } from 'vitest'

import {
  validateCsvConfig,
  validateFlrConfig,
  validateJsonConfig,
  validatePdfConfig,
  validateXlsxConfig,
  validateXmlConfig,
} from '../src/config.js'
import {
  csvManifest,
  flrManifest,
  jsonManifest,
  pdfManifest,
  xlsxManifest,
  xmlManifest,
} from '../src/manifest.js'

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

describe.each([
  ['csv', csvManifest, validateCsvConfig],
  ['xlsx', xlsxManifest, validateXlsxConfig],
  ['json', jsonManifest, validateJsonConfig],
  ['flr', flrManifest, validateFlrConfig],
  ['xml', xmlManifest, validateXmlConfig],
  ['pdf', pdfManifest, validatePdfConfig],
] as const)('%s manifest', (id, manifest, validate) => {
  it('validates against connector-manifest.schema.json and names the engine', () => {
    const res = validateManifest(manifest)
    expect(res.ok, JSON.stringify(res)).toBe(true)
    expect(manifest.id).toBe(id)
    expect(manifest.capabilities.cursorKinds).toEqual(['file-watermark'])
  })
  it('describes every option', () => {
    const missing: string[] = []
    collectUndescribedLeaves(manifest.configSchema, '', missing)
    expect(missing).toEqual([])
  })
  it('accepts every example', () => {
    for (const ex of manifest.examples) expect(validate(ex.config).ok, ex.title).toBe(true)
  })
  it('rejects an unknown property and a missing path', () => {
    expect(validate({ path: './x', bogus: 1 }).ok).toBe(false)
    expect(validate({}).ok).toBe(false)
  })
})

it('xml config: records and arrays are written without namespace prefixes', () => {
  const xml = (options: unknown): boolean => validateXmlConfig({ path: 'a.xml', options }).ok
  expect(xml({ records: 'Orders/Order', arrays: ['Lines/Line'] })).toBe(true)
  expect(xml({ records: 'a:Orders/Order' })).toBe(false)
  expect(xml({ records: 'Orders/Order', arrays: ['x:Line'] })).toBe(false)
})

it('csv config accepts the csv-to-postgres example shape', () => {
  expect(
    validateCsvConfig({
      path: './data/customers-*.csv',
      options: { delimiter: ';', encoding: 'latin1' },
      schema: { mode: 'infer', sampleRows: 10000, onConflict: 'widen' },
      key: { fields: ['KundenNr'] },
    }).ok,
  ).toBe(true)
})

describe('M3 interview metadata', () => {
  const all = [csvManifest, xlsxManifest, jsonManifest, flrManifest, xmlManifest, pdfManifest]
  it('every file manifest declares interface: file and no domain', () => {
    for (const m of all) {
      expect(m.interface, m.id).toBe('file')
      expect(m.domain, m.id).toBeUndefined()
      expect(validateManifest(m).ok, m.id).toBe(true)
    }
  })
  it('key.fields and header.required are asked as columns; the pdf row anchor as a column', () => {
    const props = (m: JsonSchema): Record<string, JsonSchema> =>
      m['properties'] as Record<string, JsonSchema>
    expect((props(csvManifest.configSchema)['key'] as JsonSchema)['properties']).toMatchObject({
      fields: { 'x-portara': { ask: 'columns' } },
    })
    const header = (
      props(props(csvManifest.configSchema)['options'] as JsonSchema)['header'] as JsonSchema
    )['properties'] as Record<string, JsonSchema>
    expect(header['required']).toMatchObject({ 'x-portara': { ask: 'columns' } })
    expect(
      props(props(pdfManifest.configSchema)['options'] as JsonSchema)['rowAnchor'],
    ).toMatchObject({ 'x-portara': { ask: 'column' } })
  })
})
