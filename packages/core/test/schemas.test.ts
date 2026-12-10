import { describe, expect, it } from 'vitest'

import {
  type ConnectorManifest,
  CURSOR_KINDS,
  type RowEnvelope,
  type RowMeta,
  schemas,
  type StreamDescriptor,
  validateManifest,
  validateNdjsonRecord,
  validatePipelineConfig,
  validateRowEnvelope,
} from '../src/index.js'

const manifest: ConnectorManifest = {
  manifestVersion: 1,
  id: 'fixture',
  kind: 'source',
  displayName: 'Fixture engine',
  version: '0.0.0',
  configSchema: { type: 'object', properties: { rows: { type: 'array' } }, required: ['rows'] },
  capabilities: { incremental: true, cursorKinds: ['keyset'], declaredSchema: false },
  strategies: {
    auth: [{ id: 'none', description: 'No auth', paramsSchema: { type: 'object' } }],
  },
  examples: [{ title: 'two rows', config: { rows: [{ id: 1 }, { id: 2 }] } }],
}

const row: RowEnvelope = {
  payload: { id: 1 },
  meta: {
    idempotencyKey: 'k1',
    sourceId: 's',
    streamId: 'tx',
    runId: '01J0000000000000000000RUN0',
    batchId: '01J000000000000000000BATCH',
    ordinal: 0,
    extractedAt: '2026-09-23T10:00:00.000Z',
  },
}

describe('schemas', () => {
  it('exposes the four contract schemas with stable $ids', () => {
    expect(schemas.connectorManifest.$id).toBe(
      'https://portara.dev/schemas/v1/connector-manifest.schema.json',
    )
    expect(schemas.pipeline.$id).toBe('https://portara.dev/schemas/v1/pipeline.schema.json')
    expect(schemas.rowEnvelope.$id).toBe('https://portara.dev/schemas/v1/row-envelope.schema.json')
    expect(schemas.ndjsonRecord.$id).toBe(
      'https://portara.dev/schemas/v1/ndjson-record.schema.json',
    )
  })
})

describe('schema ↔ type drift guards', () => {
  it('cursor.schema.json enumerates exactly CURSOR_KINDS', () => {
    const enumValues = (schemas.cursor['$defs'] as { kind: { enum: string[] } }).kind.enum
    expect([...enumValues].sort()).toEqual([...CURSOR_KINDS].sort())
  })

  it('ndjson-record streamDescriptor lists exactly the StreamDescriptor fields', () => {
    const props = (
      schemas.ndjsonRecord['$defs'] as { streamDescriptor: { properties: Record<string, unknown> } }
    ).streamDescriptor.properties
    const fields: Record<keyof StreamDescriptor, true> = {
      name: true,
      schema: true,
      keyFields: true,
      cursorField: true,
      supportsIncremental: true,
    }
    expect(Object.keys(props).sort()).toEqual(Object.keys(fields).sort())
  })

  it('row-envelope meta lists exactly the RowMeta fields', () => {
    const props = (
      schemas.rowEnvelope['properties'] as { meta: { properties: Record<string, unknown> } }
    ).meta.properties
    const fields: Record<keyof RowMeta, true> = {
      idempotencyKey: true,
      sourceId: true,
      streamId: true,
      runId: true,
      batchId: true,
      ordinal: true,
      extractedAt: true,
      raw: true,
    }
    expect(Object.keys(props).sort()).toEqual(Object.keys(fields).sort())
  })
})

describe('validateManifest', () => {
  it('accepts a well-formed manifest', () => {
    expect(validateManifest(manifest)).toEqual({ ok: true, value: manifest })
  })

  it('rejects manifestVersion 2 at /manifestVersion', () => {
    const res = validateManifest({ ...manifest, manifestVersion: 2 })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.errors.map((e) => e.path)).toContain('/manifestVersion')
  })

  it('reports a missing required property by its own path', () => {
    const { configSchema: _dropped, ...noSchema } = manifest
    const res = validateManifest(noSchema)
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.errors.map((e) => e.path)).toContain('/configSchema')
  })

  it('rejects an unknown cursor kind', () => {
    const res = validateManifest({
      ...manifest,
      capabilities: { ...manifest.capabilities, cursorKinds: ['rowid'] },
    })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.errors[0]!.path).toBe('/capabilities/cursorKinds/0')
  })
})

describe('validateRowEnvelope', () => {
  it('accepts a well-formed row', () => {
    expect(validateRowEnvelope(row).ok).toBe(true)
  })

  it('rejects an empty idempotency key at /meta/idempotencyKey', () => {
    const res = validateRowEnvelope({ ...row, meta: { ...row.meta, idempotencyKey: '' } })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.errors[0]!.path).toBe('/meta/idempotencyKey')
  })

  it('rejects a non-ISO extractedAt', () => {
    const res = validateRowEnvelope({ ...row, meta: { ...row.meta, extractedAt: 'yesterday' } })
    expect(res.ok).toBe(false)
  })
})

describe('validateNdjsonRecord', () => {
  it('accepts each record type', () => {
    const header = {
      type: 'header',
      format: 'portara-ndjson',
      formatVersion: 1,
      runId: 'r',
      sourceId: 's',
      stream: { name: 'tx', supportsIncremental: false },
      startedAt: '2026-09-23T10:00:00.000Z',
    }
    const batch = {
      type: 'batch',
      batchId: 'b',
      seq: 0,
      streamId: 'tx',
      rowCount: 1,
      cursor: { kind: 'none', value: null },
    }
    const end = {
      type: 'end',
      rows: 1,
      batches: 1,
      cursor: { kind: 'none', value: null },
      finishedAt: '2026-09-23T10:00:01.000Z',
    }
    for (const rec of [header, { type: 'row', row }, batch, end]) {
      expect(validateNdjsonRecord(rec), JSON.stringify(rec)).toMatchObject({ ok: true })
    }
  })

  it('rejects an unknown record type', () => {
    expect(validateNdjsonRecord({ type: 'bogus' }).ok).toBe(false)
  })

  it('rejects a row record whose row lacks meta', () => {
    expect(validateNdjsonRecord({ type: 'row', row: { payload: {} } }).ok).toBe(false)
  })
})

describe('pipeline incremental.start', () => {
  const pipelineWith = (incremental: unknown): unknown => ({
    version: 1,
    pipeline: 'p',
    source: { id: 's', type: 'rest' },
    incremental,
  })

  it('accepts a string start', () => {
    expect(validatePipelineConfig(pipelineWith({ cursorField: 'x', start: '2026-09-01' })).ok).toBe(
      true,
    )
  })

  it('rejects a non-string start at /incremental/start', () => {
    const res = validatePipelineConfig(pipelineWith({ cursorField: 'x', start: 5 }))
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.errors.map((e) => e.path)).toContain('/incremental/start')
  })
})
