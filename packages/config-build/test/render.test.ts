import type { ConnectorManifest, JsonObject } from '@portara-io/core'

import { compileValidator, sourceEngineConfig, validatePipelineConfig } from '@portara-io/core'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { renderPipeline } from '../src/render/pipeline.js'
import { questionsFromIssues } from '../src/validate/reask.js'

const here = dirname(fileURLToPath(import.meta.url))
const registry = JSON.parse(
  readFileSync(join(here, '..', '..', '..', 'specs', 'connectors.json'), 'utf8'),
) as ConnectorManifest[]
const byId = (id: string): ConnectorManifest =>
  registry.find((m) => m.id === id) as ConnectorManifest

describe('renderPipeline', () => {
  it('unfolds key and incremental to the root, keeps source first, drops schema defaults', () => {
    const doc = renderPipeline(
      {
        path: './a.csv',
        options: { delimiter: ';', headerRow: 1 },
        key: { fields: ['id'] },
        maxRejects: 100,
      },
      byId('csv'),
      { pipeline: 'p', sourceId: 's' },
    )
    expect(Object.keys(doc)).toEqual(['version', 'pipeline', 'source', 'key'])
    expect(doc['source']).toEqual({
      id: 's',
      type: 'csv',
      path: './a.csv',
      options: { delimiter: ';' },
    })
    expect(doc['key']).toEqual({ fields: ['id'] })
  })
  it('unfolds schema only for a manifest that declares it', () => {
    const files = renderPipeline({ path: 'x', schema: { mode: 'declared' } }, byId('csv'), {})
    expect(files['schema']).toEqual({ mode: 'declared' })
    expect(
      renderPipeline({ baseUrl: 'x', streams: [] }, byId('rest'), {})['schema'],
    ).toBeUndefined()
  })
  it('round-trips every manifest example through sourceEngineConfig', () => {
    for (const m of registry) {
      const validate = compileValidator<JsonObject>(m.configSchema)
      for (const ex of m.examples) {
        const doc = renderPipeline(ex.config, m, { pipeline: 'p', sourceId: 's' })
        const loaded = validatePipelineConfig(doc)
        expect(loaded.ok, `${m.id}: ${ex.title}: ${JSON.stringify(loaded)}`).toBe(true)
        if (!loaded.ok) continue
        const back = validate(sourceEngineConfig(loaded.value, m))
        const original = validate(ex.config)
        expect(back, `${m.id}: ${ex.title}`).toEqual(original)
      }
    }
  })
})

describe('questionsFromIssues', () => {
  it('turns an issue into a question at its pointer, typed by the schema, with the previous answer as default', () => {
    const qs = questionsFromIssues(
      [
        { path: '/source/options/delimiter', message: 'must be string', keyword: 'type' },
        {
          path: '/source/optoins',
          message: 'is not a known property',
          keyword: 'additionalProperties',
        },
        { path: '/pipeline', message: 'is required', keyword: 'required' },
      ],
      byId('csv'),
      { options: { delimiter: 5 } },
      [],
      { '/source/options/delimiter': 5 },
    )
    expect(qs[0]).toMatchObject({
      property: '/source/options/delimiter',
      kind: 'text',
      message: 'must be string',
      default: 5,
      required: true,
      group: 'source',
    })
    expect(qs[1]).toMatchObject({
      property: '/source/optoins',
      kind: 'raw',
      message: 'is not a known property',
    })
    expect(qs[2]).toMatchObject({ property: '/pipeline', kind: 'text', group: 'identity' })
  })
})
