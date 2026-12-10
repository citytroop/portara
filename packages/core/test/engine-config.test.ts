import { describe, expect, it } from 'vitest'

import type { ConnectorManifest, PipelineConfig } from '../src/index.js'

import { loadPipelineConfig, sourceEngineConfig, targetEngineConfig } from '../src/index.js'

const base: PipelineConfig = {
  version: 1,
  pipeline: 'p',
  mode: 'sync',
  source: {
    id: 'crm',
    type: 'rest',
    baseUrl: 'https://api.example.com',
    streams: [{ name: 'customers', request: { path: '/customers' } }],
  },
}

describe('sourceEngineConfig', () => {
  it('drops id and type and keeps the rest of the source block', () => {
    expect(sourceEngineConfig(base)).toEqual({
      baseUrl: 'https://api.example.com',
      streams: [{ name: 'customers', request: { path: '/customers' } }],
    })
  })

  it('folds incremental and key in when the pipeline declares them', () => {
    const pipeline: PipelineConfig = {
      ...base,
      incremental: { cursorField: 'updated_at', overlap: '1h' },
      key: { fields: ['id'] },
    }
    expect(sourceEngineConfig(pipeline)).toEqual({
      baseUrl: 'https://api.example.com',
      streams: [{ name: 'customers', request: { path: '/customers' } }],
      incremental: { cursorField: 'updated_at', overlap: '1h' },
      key: { fields: ['id'] },
    })
  })

  it('does not mutate the pipeline it folds', () => {
    const pipeline: PipelineConfig = { ...base, key: { strategy: 'banking-tiered' } }
    const config = sourceEngineConfig(pipeline)
    delete config['baseUrl']
    expect(pipeline.source['baseUrl']).toBe('https://api.example.com')
    expect(pipeline.source['id']).toBe('crm')
  })
})

describe('sourceEngineConfig schema fold', () => {
  const withSchema = {
    version: 1,
    pipeline: 'p',
    mode: 'migration',
    source: { id: 's', type: 'csv', path: './x.csv' },
    schema: { mode: 'infer', sampleRows: 10 },
    key: { fields: ['id'] },
  } as unknown as PipelineConfig

  const manifestWith = (props: Record<string, unknown>): ConnectorManifest =>
    ({
      manifestVersion: 1,
      id: 'x',
      kind: 'source',
      displayName: 'x',
      version: '0',
      configSchema: { type: 'object', properties: props },
      capabilities: { incremental: false, cursorKinds: ['none'], declaredSchema: false },
      examples: [],
    }) as ConnectorManifest

  it('folds schema only when the manifest declares a schema property', () => {
    expect(sourceEngineConfig(withSchema)).toEqual({ path: './x.csv', key: { fields: ['id'] } })
    expect(sourceEngineConfig(withSchema, manifestWith({ path: {} }))).toEqual({
      path: './x.csv',
      key: { fields: ['id'] },
    })
    expect(sourceEngineConfig(withSchema, manifestWith({ path: {}, schema: {} }))).toEqual({
      path: './x.csv',
      key: { fields: ['id'] },
      schema: { mode: 'infer', sampleRows: 10 },
    })
  })
})

describe('targetEngineConfig', () => {
  it('strips id/type/write/ddl, keeps the rest', () => {
    const res = loadPipelineConfig(
      'version: 1\npipeline: p\nmode: migration\nsource: { id: s, type: csv }\n' +
        'target:\n  id: t\n  type: postgres\n  connection: "x"\n  table: tx\n  write: { mode: append }\n  ddl: managed\n',
    )
    expect(res.ok).toBe(true)
    if (res.ok) expect(targetEngineConfig(res.value)).toEqual({ connection: 'x', table: 'tx' })
  })
})
