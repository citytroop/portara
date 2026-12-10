import type { ConnectorManifest, JsonSchema } from '@portara-io/core'

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { walkConfig } from '../src/interview/walker.js'
import { enginePointer, pipelinePointer } from '../src/render/pointer-map.js'
import { ledgerFileManifest } from './fixtures/ledger-file-manifest.js'

const here = dirname(fileURLToPath(import.meta.url))
/** The committed registry: every shipped manifest, with no dependency on an engine package. */
const registry = JSON.parse(
  readFileSync(join(here, '..', '..', '..', 'specs', 'connectors.json'), 'utf8'),
) as ConnectorManifest[]

const manifest = (
  configSchema: JsonSchema,
  extra: Partial<ConnectorManifest> = {},
): ConnectorManifest => ({
  manifestVersion: 1,
  id: 'fixture',
  kind: 'source',
  displayName: 'Fixture',
  version: '0.0.0',
  configSchema,
  capabilities: { incremental: false, cursorKinds: ['none'], declaredSchema: false },
  examples: [],
  ...extra,
})

const walk = (
  schema: JsonSchema,
  config = {},
  columns: string[] = [],
  askOptional = false,
  extra = {},
) => walkConfig({ manifest: manifest(schema, extra), config, columns, askOptional })

describe('pointer maps', () => {
  it('folds key, incremental and schema to the root and the rest under source', () => {
    expect(pipelinePointer('/options/delimiter')).toBe('/source/options/delimiter')
    expect(pipelinePointer('/key/fields')).toBe('/key/fields')
    expect(pipelinePointer('/keyFields')).toBe('/source/keyFields')
    expect(enginePointer('/source/options/delimiter')).toBe('/options/delimiter')
    expect(enginePointer('/incremental/cursorField')).toBe('/incremental/cursorField')
    expect(enginePointer('/pipeline')).toBeUndefined()
    expect(enginePointer('/source/id')).toBeUndefined()
  })
})

describe('walkConfig', () => {
  it('asks required scalars, not optional ones, not ones with a default, not settled ones', () => {
    const qs = walk(
      {
        type: 'object',
        required: ['path', 'n'],
        properties: {
          path: { type: 'string', description: 'The file.' },
          n: { type: 'integer' },
          opt: { type: 'string' },
          def: { type: 'string', default: 'x' },
        },
      },
      { n: 3 },
    )
    expect(qs.map((q) => q.property)).toEqual(['/source/path'])
    expect(qs[0]).toMatchObject({
      kind: 'text',
      message: 'The file.',
      required: true,
      group: 'source',
    })
  })
  it('asks optional scalars with --all; a property without a description is asked by name', () => {
    const qs = walk({ type: 'object', properties: { opt: { type: 'boolean' } } }, {}, [], true)
    expect(qs).toEqual([
      {
        property: '/source/opt',
        message: 'opt',
        kind: 'boolean',
        required: false,
        group: 'source',
      },
    ])
  })
  it('turns enum into choice and settles a const', () => {
    const qs = walk({
      type: 'object',
      required: ['mode', 'kind'],
      properties: { mode: { enum: ['a', 'b'] }, kind: { const: 'fixed' } },
    })
    expect(qs).toHaveLength(1)
    expect(qs[0]).toMatchObject({
      property: '/source/mode',
      kind: 'choice',
      options: [{ value: 'a' }, { value: 'b' }],
    })
  })
  it('a strategy oneOf asks the strategy from the catalog, then the branch parameters', () => {
    const schema: JsonSchema = {
      type: 'object',
      properties: {
        auth: {
          oneOf: [
            { type: 'object', required: ['strategy'], properties: { strategy: { const: 'none' } } },
            {
              type: 'object',
              required: ['strategy', 'token'],
              properties: {
                strategy: { const: 'bearer' },
                token: { type: 'string', 'x-portara': { ask: 'secret' } },
              },
            },
          ],
        },
      },
    }
    const extra = {
      strategies: {
        auth: [
          { id: 'none', description: 'No auth.', paramsSchema: {} },
          { id: 'bearer', description: 'Bearer token.', paramsSchema: {} },
        ],
      },
    }
    const first = walk(schema, {}, [], false, extra)
    expect(first).toHaveLength(1)
    expect(first[0]).toMatchObject({
      property: '/source/auth/strategy',
      kind: 'choice',
      group: 'auth',
      options: [
        { value: 'none', description: 'No auth.' },
        { value: 'bearer', description: 'Bearer token.' },
      ],
    })
    const second = walk(schema, { auth: { strategy: 'bearer' } }, [], false, extra)
    expect(second).toEqual([
      {
        property: '/source/auth/token',
        message:
          'token — write the name of the environment variable that holds it, as ${env.NAME}; the value itself is never written to the recipe.',
        kind: 'secret',
        required: true,
        group: 'auth',
      },
    ])
    expect(walk(schema, { auth: { strategy: 'none' } }, [], false, extra)).toEqual([])
  })
  it('a strategy added to the catalog appears with no other change', () => {
    const rest = registry.find((m) => m.id === 'rest') as ConnectorManifest
    const extended: ConnectorManifest = structuredClone(rest)
    const branches = (
      (extended.configSchema['properties'] as Record<string, JsonSchema>)['auth'] as JsonSchema
    )['oneOf'] as JsonSchema[]
    branches.push({
      type: 'object',
      required: ['strategy', 'realm'],
      properties: {
        strategy: { const: 'foo-token' },
        realm: { type: 'string', description: 'The realm.' },
      },
    })
    ;(
      extended.strategies as Record<
        string,
        { id: string; description: string; paramsSchema: JsonSchema }[]
      >
    )['auth']?.push({
      id: 'foo-token',
      description: 'A made-up strategy.',
      paramsSchema: {},
    })
    const qs = walkConfig({
      manifest: extended,
      config: { baseUrl: 'http://x', streams: [{ name: 's', request: { path: '/' } }] },
      columns: [],
      askOptional: false,
    })
    const strategy = qs.find((q) => q.property === '/source/auth/strategy')
    expect(
      strategy?.options?.some(
        (o) => o.value === 'foo-token' && o.description === 'A made-up strategy.',
      ),
    ).toBe(true)
    const after = walkConfig({
      manifest: extended,
      config: {
        baseUrl: 'http://x',
        auth: { strategy: 'foo-token' },
        streams: [{ name: 's', request: { path: '/' } }],
      },
      columns: [],
      askOptional: false,
    })
    expect(after.map((q) => q.property)).toContain('/source/auth/realm')
  })
  it('arrays of objects: asks the first item, then whether to add another', () => {
    const schema: JsonSchema = {
      type: 'object',
      required: ['streams'],
      properties: {
        streams: {
          type: 'array',
          minItems: 1,
          items: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } },
        },
      },
    }
    expect(walk(schema).map((q) => q.property)).toEqual(['/source/streams/0/name'])
    const after = walk(schema, { streams: [{ name: 'a' }] })
    expect(after).toEqual([
      {
        property: '/source/streams/1',
        message: 'add another streams entry?',
        kind: 'boolean',
        default: false,
        required: false,
        group: 'streams',
      },
    ])
    expect(walk(schema, { streams: [{ name: 'a' }, {}] }).map((q) => q.property)).toEqual([
      '/source/streams/1/name',
    ])
  })
  it('hints: column and columns offer the sample columns; a scalar array without a hint is raw', () => {
    const schema: JsonSchema = {
      type: 'object',
      required: ['anchor', 'keys', 'other'],
      properties: {
        anchor: { type: 'string', 'x-portara': { ask: 'column' } },
        keys: { type: 'array', items: { type: 'string' }, 'x-portara': { ask: 'columns' } },
        other: { type: 'array', items: { type: 'string' } },
      },
    }
    const qs = walk(schema, {}, ['Date', 'Amount'])
    expect(qs[0]).toMatchObject({
      kind: 'column',
      options: [{ value: 'Date' }, { value: 'Amount' }],
    })
    expect(qs[1]).toMatchObject({
      kind: 'columns',
      options: [{ value: 'Date' }, { value: 'Amount' }],
    })
    expect(qs[2]).toMatchObject({ kind: 'raw' })
  })
  it('a strategy string under a catalogued property is a choice', () => {
    const qs = walk(
      {
        type: 'object',
        properties: { key: { type: 'object', properties: { strategy: { type: 'string' } } } },
      },
      { key: {} },
      [],
      true,
      { strategies: { key: [{ id: 'banking-tiered', description: 'Tiered.', paramsSchema: {} }] } },
    )
    expect(qs.find((q) => q.property === '/key/strategy')).toMatchObject({
      kind: 'choice',
      options: [{ value: 'banking-tiered', description: 'Tiered.' }],
    })
  })
  it('fieldMap: one map question per required output, then one for another name', () => {
    const schema: JsonSchema = {
      type: 'object',
      required: ['fieldMap'],
      properties: {
        fieldMap: {
          type: 'object',
          required: ['amount'],
          properties: {
            amount: { description: 'Signed amount.' },
            description: { description: 'Free text.' },
          },
          additionalProperties: { $ref: '#/$defs/fieldMapExpression' },
        },
      },
      $defs: { fieldMapExpression: { oneOf: [{ type: 'string' }] } },
    }
    const qs = walk(schema, {}, ['Amt', 'Memo'])
    expect(qs.map((q) => q.property)).toEqual(['/source/fieldMap/amount', '/source/fieldMap/-'])
    expect(qs[0]).toMatchObject({
      kind: 'map',
      required: true,
      message: 'Signed amount.',
      options: [{ value: 'Amt' }, { value: 'Memo' }],
      group: 'fieldMap',
    })
    expect(qs[1]).toMatchObject({ kind: 'text', required: false })
    const all = walk(schema, { fieldMap: { amount: 'Amt' } }, ['Amt', 'Memo'], true)
    expect(all.map((q) => q.property)).toEqual([
      '/source/fieldMap/description',
      '/source/fieldMap/-',
    ])
  })
  it('fieldMap anyOf (a profile manifest): one choice at /- naming the alternatives until one is mapped', () => {
    const walkLedger = (fieldMap: Record<string, unknown>) =>
      walkConfig({
        manifest: ledgerFileManifest,
        config: { format: 'csv', path: 'x', account: { id: 'a' }, fieldMap } as never,
        columns: ['Date', 'Amt'],
        askOptional: false,
      }).filter((q) => q.property.startsWith('/source/fieldMap'))
    const open = walkLedger({ amount: 'Amt' })
    expect(open).toEqual([
      {
        property: '/source/fieldMap/-',
        message: 'map at least one of bookingDate / valueDate / transactionDate: which?',
        kind: 'choice',
        options: [{ value: 'bookingDate' }, { value: 'valueDate' }, { value: 'transactionDate' }],
        required: true,
        group: 'fieldMap',
      },
    ])
    // A placeholder from the choice satisfies it: the map question follows, and `/-` is free text again.
    const placeholder = walkLedger({ amount: 'Amt', valueDate: null })
    expect(placeholder.find((q) => q.property === '/source/fieldMap/-')).toMatchObject({
      kind: 'text',
      required: false,
    })
  })
  it('follows $ref and makes an unknown construct a raw question', () => {
    const schema: JsonSchema = {
      type: 'object',
      required: ['a', 'weird'],
      properties: { a: { $ref: '#/$defs/dur' }, weird: { allOf: [{ type: 'string' }] } },
      $defs: { dur: { type: 'string', pattern: '^[0-9]+s$', description: 'Seconds.' } },
    }
    const qs = walk(schema)
    expect(qs[0]).toMatchObject({ property: '/source/a', kind: 'text', message: 'Seconds.' })
    expect(qs[1]).toMatchObject({ property: '/source/weird', kind: 'raw' })
  })
  it('walks every shipped manifest from an empty config without throwing', () => {
    for (const m of registry) {
      expect(() =>
        walkConfig({ manifest: m, config: {}, columns: [], askOptional: true }),
      ).not.toThrow()
    }
  })
})
