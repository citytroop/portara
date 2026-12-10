import { describe, expect, it } from 'vitest'

import { compileValidator, validateManifest, validateSourceProfile } from '../src/index.js'

const manifest = {
  manifestVersion: 1,
  id: 'fixture',
  kind: 'source',
  displayName: 'Fixture',
  version: '0.0.0',
  configSchema: { type: 'object', properties: {} },
  capabilities: { incremental: false, cursorKinds: ['none'], declaredSchema: false },
  examples: [],
}

describe('manifest interface and domain', () => {
  it('accepts interface and domain', () => {
    const r = validateManifest({ ...manifest, interface: 'file', domain: 'banking' })
    expect(r.ok, JSON.stringify(r)).toBe(true)
  })
  it('rejects an unknown interface', () => {
    expect(validateManifest({ ...manifest, interface: 'ftp' }).ok).toBe(false)
  })
})

describe('x-portara hints', () => {
  it('compiles a schema that carries x-portara', () => {
    const validate = compileValidator({
      type: 'object',
      properties: { token: { type: 'string', 'x-portara': { ask: 'secret' } } },
    })
    expect(validate({ token: 'x' }).ok).toBe(true)
  })
  it('rejects an unknown ask value at compile time', () => {
    expect(() =>
      compileValidator({
        type: 'object',
        properties: { t: { type: 'string', 'x-portara': { ask: 'shout' } } },
      }),
    ).toThrow()
  })
})

describe('source profile schema', () => {
  it('validates a minimal profile', () => {
    const r = validateSourceProfile({
      profileVersion: 1,
      sourceId: 's',
      type: 'csv',
      pipeline: 'p',
      generatedAt: '2026-10-07T00:00:00.000Z',
      runId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
      sampleRows: 200,
      streams: [
        {
          name: 'rows',
          supportsIncremental: true,
          cursorKind: 'file-watermark',
          rowsSampled: 2,
          batchesRead: 1,
          fields: [
            {
              path: 'id',
              types: { number: 2 },
              type: 'number',
              nulls: 0,
              distinct: 2,
              distinctCapped: false,
              shapes: [{ shape: '9', count: 2 }],
              candidateKey: false,
              candidateCursor: false,
            },
          ],
          otherKeys: 0,
          candidateKeys: [],
          candidateCursors: [],
        },
      ],
    })
    expect(r.ok, JSON.stringify(r)).toBe(true)
  })
  it('rejects a field that carries a sample value', () => {
    const r = validateSourceProfile({
      profileVersion: 1,
      streams: [{ fields: [{ path: 'a', example: 'x' }] }],
    })
    expect(r.ok).toBe(false)
  })
})
