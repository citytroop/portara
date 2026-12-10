import { describe, expect, it } from 'vitest'

import { prefillFromSampleResponse } from '../src/prefill/sample-response.js'

describe('prefillFromSampleResponse', () => {
  it('one record array: records settled at 1; unique field → keyFields at 0.7; dates → cursor choice; columns listed', () => {
    const p = prefillFromSampleResponse({
      data: [
        {
          id: 1,
          updated_at: '2026-01-01T10:00:00Z',
          name: 'ZQX-SENTINEL',
          addr: { city: 'A', zip: '1' },
        },
        {
          id: 2,
          updated_at: '2026-01-01T10:00:00Z',
          name: 'ZQX-SENTINEL',
          addr: { city: 'B', zip: '2' },
        },
      ],
      meta: { page: 1 },
    })
    expect(p.config).toEqual({ streams: [{ records: '$.data[*]', keyFields: ['id'] }] })
    expect(p.findings).toEqual([
      { property: '/streams/0/records', value: '$.data[*]', confidence: 1 },
      { property: '/streams/0/keyFields', value: ['id'], confidence: 0.7 },
    ])
    expect(p.questions).toEqual([
      {
        property: '/incremental/cursorField',
        message:
          'fields whose values are all dates or date-times; pick the one that advances (null for a full read every run)',
        options: ['updated_at'],
        required: false,
      },
    ])
    expect(p.columns).toEqual(['id', 'updated_at', 'name', 'addr', 'addr.city', 'addr.zip'])
    expect(JSON.stringify(p)).not.toContain('ZQX-SENTINEL')
  })
  it('several record arrays: only the records choice; key, cursor and columns wait for it', () => {
    const p = prefillFromSampleResponse({
      a: [
        { x: 1, y: 'p' },
        { x: 2, y: 'q' },
      ],
      b: [{ z: 1 }],
    })
    expect(p.config).toEqual({})
    expect(p.questions).toHaveLength(1)
    expect(p.questions[0]?.property).toBe('/streams/0/records')
    expect(p.questions[0]?.options).toEqual(['$.a[*]', '$.b[*]'])
    expect(p.columns).toEqual([])
    expect(p.notes[0]).toContain('records path')
  })
  it('a root array of objects is $[*]', () => {
    expect(prefillFromSampleResponse([{ id: 'a' }, { id: 'b' }]).config).toEqual({
      streams: [{ records: '$[*]', keyFields: ['id'] }],
    })
  })
  it('a bare array of scalars or a scalar document pre-fills nothing and says why', () => {
    for (const doc of [[1, 2, 3], 'x', { n: 1 }]) {
      const p = prefillFromSampleResponse(doc)
      expect(p.config).toEqual({})
      expect(p.findings).toEqual([])
      expect(p.notes[0]).toContain('no array of objects')
    }
  })
})
