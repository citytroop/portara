import type { ConnectorManifest, Detection } from '@portara-io/core'

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { engineQuestion, pickManifest } from '../src/interview/engine-choice.js'
import { planInterview } from '../src/interview/plan.js'
import { prefillFromDetection } from '../src/prefill/detection.js'
import { prefillFromSampleResponse } from '../src/prefill/sample-response.js'
import { questionsFromIssues } from '../src/validate/reask.js'
import { ledgerFileManifest } from './fixtures/ledger-file-manifest.js'

const here = dirname(fileURLToPath(import.meta.url))
const registry = JSON.parse(
  readFileSync(join(here, '..', '..', '..', 'specs', 'connectors.json'), 'utf8'),
) as ConnectorManifest[]
const byId = (id: string): ConnectorManifest =>
  registry.find((m) => m.id === id) as ConnectorManifest

const csvDetection: Detection = {
  type: 'csv',
  config: {
    type: 'csv',
    path: 'data/jan.csv',
    options: { delimiter: ';', headerRow: 1 },
    fields: { Amount: { type: 'decimal' } },
    key: { fields: ['Id'] },
  },
  findings: [
    { property: '/options/delimiter', value: ';', confidence: 1 },
    { property: '/options/headerRow', value: 1, confidence: 0.7 },
    { property: '/fields/Amount/type', value: 'decimal', confidence: 1 },
    { property: '/key/fields', value: ['Id'], confidence: 0.7 },
  ],
  questions: [
    {
      property: '/fields/Date/pattern',
      message: 'every date fits more than one pattern',
      options: ['dd/MM/yyyy', 'MM/dd/yyyy'],
    },
  ],
  columns: ['Id', 'Date', 'Amount', 'Memo'],
}

describe('prefillFromDetection', () => {
  it('drops type, keeps only properties the manifest admits, and proposes the path at 0.5', () => {
    const p = prefillFromDetection(csvDetection, byId('csv'))
    expect(p.config['type']).toBeUndefined()
    expect(p.config['options']).toEqual({ delimiter: ';', headerRow: 1 })
    expect(p.findings).toContainEqual({ property: '/path', value: 'data/jan.csv', confidence: 0.5 })
    expect(p.columns).toEqual(csvDetection.columns)
    expect(p.config['fields']).toEqual({ Amount: { type: 'decimal' }, Date: { type: 'date' } })
    expect(p.findings[0]).toEqual({ property: '/path', value: 'data/jan.csv', confidence: 0.5 })
  })
  it('for a profile with a format enum sets format from the detected type', () => {
    const p = prefillFromDetection(csvDetection, ledgerFileManifest)
    expect(p.config['format']).toBe('csv')
    expect(p.config['options']).toEqual({ delimiter: ';', headerRow: 1 })
    expect(p.config['key']).toBeUndefined() // the profile has no key property
  })
})

describe('planInterview', () => {
  const prefill = prefillFromDetection(csvDetection, byId('csv'))
  it('asks identity, low-confidence findings, detection questions and walker questions, in that order, with defaults', () => {
    const plan = planInterview({
      manifest: byId('csv'),
      prefill,
      answers: {},
      identityDefaults: { pipeline: 'jan', sourceId: 'jan' },
    })
    expect(plan.open.map((q) => q.property)).toEqual([
      '/pipeline',
      '/source/id',
      '/source/path',
      '/source/options/headerRow',
      '/key/fields',
      '/source/fields/Date/pattern',
    ])
    expect(plan.open[0]).toMatchObject({ kind: 'text', default: 'jan', group: 'identity' })
    expect(plan.open[3]).toMatchObject({ kind: 'number', default: 1, confidence: 0.7 })
    expect(plan.open[4]).toMatchObject({
      kind: 'columns',
      default: ['Id'],
      confidence: 0.7,
      options: [{ value: 'Id' }, { value: 'Date' }, { value: 'Amount' }, { value: 'Memo' }],
    })
    expect(plan.open[5]).toMatchObject({
      kind: 'choice',
      options: [{ value: 'dd/MM/yyyy' }, { value: 'MM/dd/yyyy' }],
      group: 'fields',
    })
    // The guess stays in the config meanwhile.
    expect(plan.engineConfig['key']).toEqual({ fields: ['Id'] })
  })
  it('applies answers at asked and unasked pointers and counts them', () => {
    const plan = planInterview({
      manifest: byId('csv'),
      prefill,
      answers: {
        '/pipeline': 'jan',
        '/source/id': 'jan',
        '/source/path': './data/*.csv',
        '/source/options/headerRow': 1,
        '/key/fields': ['Id'],
        '/source/fields/Date/pattern': 'dd/MM/yyyy',
        '/source/onError': 'reject', // never asked, admitted
      },
    })
    expect(plan.open).toEqual([])
    expect(plan.identity).toEqual({ pipeline: 'jan', sourceId: 'jan' })
    expect(plan.engineConfig['path']).toBe('./data/*.csv')
    expect(plan.engineConfig['onError']).toBe('reject')
    expect(plan.engineConfig['fields']).toEqual({
      Amount: { type: 'decimal' },
      Date: { type: 'date', pattern: 'dd/MM/yyyy' },
    })
    expect(plan.answered).toBe(7)
  })
  it('an answer with an escaped column name lands', () => {
    const plan = planInterview({
      manifest: byId('csv'),
      prefill,
      answers: { '/source/fields/Amount~1Fee/type': 'decimal' },
    })
    expect((plan.engineConfig['fields'] as Record<string, unknown>)['Amount/Fee']).toEqual({
      type: 'decimal',
    })
  })
  it('true at an array index opens a new item; false closes the question', () => {
    const rest = byId('rest')
    const base = {
      manifest: rest,
      prefill: {
        config: { baseUrl: 'http://x', streams: [{ name: 'a', request: { path: '/a' } }] },
        findings: [],
        questions: [],
        columns: [],
        notes: [],
      },
    }
    const open = planInterview({ ...base, answers: { '/source/streams/1': true } })
    expect(open.open.map((q) => q.property)).toContain('/source/streams/1/name')
    const closed = planInterview({ ...base, answers: { '/source/streams/1': false } })
    expect(closed.open.map((q) => q.property)).not.toContain('/source/streams/1')
    expect((closed.engineConfig['streams'] as unknown[]).length).toBe(1)
  })
  const restBase = {
    manifest: byId('rest'),
    prefill: {
      config: { baseUrl: 'http://x' },
      findings: [],
      questions: [],
      columns: [],
      notes: [],
    },
  }
  const TOKEN_MESSAGE =
    'Static bearer token. Use ${env.NAME}; never commit the value. — write the name of the environment variable that holds it, as ${env.NAME}; the value itself is never written to the recipe.'
  const expectTokenReasked = (plan: ReturnType<typeof planInterview>, sentinel: string): void => {
    const q = plan.open.find((x) => x.property === '/source/auth/token')
    expect(q).toEqual({
      property: '/source/auth/token',
      message: TOKEN_MESSAGE,
      kind: 'secret',
      required: true,
      group: 'auth',
    })
    expect((plan.engineConfig['auth'] as Record<string, unknown>)['token']).toBeUndefined()
    expect(JSON.stringify(plan)).not.toContain(sentinel)
  }
  it('keeps a ${env.NAME} secret unchanged, whatever the order of the answers', () => {
    const a = planInterview({
      ...restBase,
      answers: { '/source/auth/token': '${env.API_TOKEN}', '/source/auth/strategy': 'bearer' },
    })
    const b = planInterview({
      ...restBase,
      answers: { '/source/auth/strategy': 'bearer', '/source/auth/token': '${env.API_TOKEN}' },
    })
    expect((a.engineConfig['auth'] as Record<string, unknown>)['token']).toBe('${env.API_TOKEN}')
    expect(a.engineConfig).toEqual(b.engineConfig)
    expect(a.open.map((q) => q.property)).not.toContain('/source/auth/token')
    expect(a.answered).toBe(2)
  })
  it('a bare variable name is not wrapped: it is removed and asked again', () => {
    const plan = planInterview({
      ...restBase,
      answers: { '/source/auth/strategy': 'bearer', '/source/auth/token': 'API_TOKEN' },
    })
    expectTokenReasked(plan, 'API_TOKEN')
    expect(plan.answered).toBe(1)
  })
  it('a pasted secret value is dropped and re-asked, never echoed', () => {
    const plan = planInterview({
      ...restBase,
      answers: {
        '/source/auth/strategy': 'bearer',
        '/source/auth/token': 'sk-live-ZQX-SENTINEL.abc',
      },
    })
    expectTokenReasked(plan, 'ZQX-SENTINEL')
    // `${env.X}` with anything around it is not a reference either.
    const wrapped = planInterview({
      ...restBase,
      answers: { '/source/auth/strategy': 'bearer', '/source/auth/token': '${env.A}ZQX' },
    })
    expectTokenReasked(wrapped, 'ZQX')
  })
  it('a secret inside an object answered at a parent pointer is dropped and re-asked', () => {
    const plan = planInterview({
      ...restBase,
      answers: { '/source/auth': { strategy: 'bearer', token: 'sk-live-ZQX-SENTINEL' } },
    })
    expectTokenReasked(plan, 'ZQX-SENTINEL')
    expect(plan.engineConfig['auth']).toEqual({ strategy: 'bearer' })
    // At the root of the engine config too.
    const deeper = planInterview({
      ...restBase,
      answers: { '/source/auth': { strategy: 'bearer', token: { nested: 'ZQX-SENTINEL' } } },
    })
    expectTokenReasked(deeper, 'ZQX-SENTINEL')
  })
  it('a non-string secret answer is dropped and re-asked, never echoed', () => {
    const plan = planInterview({
      ...restBase,
      answers: { '/source/auth/strategy': 'bearer', '/source/auth/token': 987654321777 },
    })
    expectTokenReasked(plan, '987654321777')
  })
  it('a secret under a strategy that does not admit it is removed; one with no strategy yet too', () => {
    const none = planInterview({
      ...restBase,
      answers: { '/source/auth': { strategy: 'none', token: 'ZQX-SENTINEL' } },
    })
    expect(none.engineConfig['auth']).toEqual({ strategy: 'none' })
    expect(JSON.stringify(none)).not.toContain('ZQX-SENTINEL')
    const unchosen = planInterview({
      ...restBase,
      answers: { '/source/auth': { value: 'ZQX-SENTINEL' } },
    })
    expect(unchosen.open.map((q) => q.property)).toContain('/source/auth/strategy')
    expect(JSON.stringify(unchosen)).not.toContain('ZQX-SENTINEL')
  })
  it('the walker asks a secret with the explanatory message and no default', () => {
    const plan = planInterview({ ...restBase, answers: { '/source/auth/strategy': 'bearer' } })
    expect(plan.open.find((q) => q.property === '/source/auth/token')).toEqual({
      property: '/source/auth/token',
      message: TOKEN_MESSAGE,
      kind: 'secret',
      required: true,
      group: 'auth',
    })
  })
  it('a validation error at a secret pointer never shows the previous answer, whatever its keyword', () => {
    for (const keyword of ['pattern', 'additionalProperties']) {
      const qs = questionsFromIssues(
        [{ path: '/source/auth/token', message: 'must match', keyword }],
        byId('rest'),
        { auth: { strategy: 'bearer' } },
        [],
        { '/source/auth/token': 987654321777 },
      )
      expect(qs[0]).toEqual({
        property: '/source/auth/token',
        message: TOKEN_MESSAGE,
        kind: 'secret',
        required: true,
        group: 'auth',
      })
      expect(JSON.stringify(qs)).not.toContain('987654321777')
    }
    // A secret under a strategy that does not admit it is still a secret.
    const none = questionsFromIssues(
      [{ path: '/source/auth/token', message: 'must NOT have', keyword: 'additionalProperties' }],
      byId('rest'),
      { auth: { strategy: 'none' } },
      [],
      { '/source/auth/token': 'ZQX-SENTINEL' },
    )
    expect(none[0]).toMatchObject({ kind: 'secret' })
    expect(JSON.stringify(none)).not.toContain('ZQX-SENTINEL')
    // An object answer at a parent pointer is echoed without its secret.
    const parent = questionsFromIssues(
      [{ path: '/source/auth', message: 'must match a schema in oneOf', keyword: 'oneOf' }],
      byId('rest'),
      { auth: { strategy: 'bearer' } },
      [],
      { '/source/auth': { strategy: 'bearer', token: 'ZQX-SENTINEL' } },
    )
    expect(parent[0]?.default).toEqual({ strategy: 'bearer' })
    expect(JSON.stringify(parent)).not.toContain('ZQX-SENTINEL')
  })
  it('a pre-fill question for an optional property is declinable with null', () => {
    const prefill = prefillFromSampleResponse({
      data: [
        { id: 1, ref: 'a', updated_at: '2026-01-01' },
        { id: 2, ref: 'b', updated_at: '2026-01-02' },
      ],
    })
    const base = { manifest: byId('rest'), prefill }
    const first = planInterview({ ...base, answers: {} })
    expect(first.open.find((q) => q.property === '/incremental/cursorField')).toMatchObject({
      required: false,
    })
    expect(first.open.find((q) => q.property === '/source/streams/0/keyFields')).toMatchObject({
      required: false,
    })
    const declined = planInterview({
      ...base,
      answers: { '/incremental/cursorField': null, '/incremental': null },
    })
    expect(declined.open.map((q) => q.property)).not.toContain('/incremental/cursorField')
    expect(declined.engineConfig['incremental']).toBeUndefined()
    expect(declined.answered).toBe(2)
  })
  it('a profile fieldMap: the /- date choice opens a map question; it never overwrites a mapped entry', () => {
    const base = {
      manifest: ledgerFileManifest,
      prefill: {
        config: { format: 'csv', path: 'x', account: { id: 'a', currency: 'EUR' } },
        findings: [],
        questions: [],
        columns: ['Date', 'Amt'],
        notes: [],
      },
    }
    const first = planInterview({ ...base, answers: { '/source/fieldMap/amount': 'Amt' } })
    expect(first.open.find((q) => q.property === '/source/fieldMap/-')).toMatchObject({
      kind: 'choice',
      required: true,
    })
    const chosen = planInterview({
      ...base,
      answers: { '/source/fieldMap/amount': 'Amt', '/source/fieldMap/-': 'valueDate' },
    })
    expect(chosen.open.find((q) => q.property === '/source/fieldMap/valueDate')).toMatchObject({
      kind: 'map',
      required: true,
    })
    const kept = planInterview({
      ...base,
      answers: { '/source/fieldMap/amount': 'Amt', '/source/fieldMap/-': 'amount' },
    })
    expect((kept.engineConfig['fieldMap'] as Record<string, unknown>)['amount']).toBe('Amt')
  })
  it('re-ask: anyOf alternatives are optional; a parent issue gives way to its children', () => {
    const qs = questionsFromIssues(
      [
        { path: '/source/account/currency', message: 'is required', keyword: 'required' },
        { path: '/source', message: 'must match "else" schema', keyword: 'if' },
        { path: '/source/fieldMap/bookingDate', message: 'is required', keyword: 'required' },
        { path: '/source/fieldMap/valueDate', message: 'is required', keyword: 'required' },
        { path: '/source/fieldMap', message: 'must match a schema in anyOf', keyword: 'anyOf' },
      ],
      ledgerFileManifest,
      { fieldMap: { amount: 'Amt' }, account: { id: 'a' } },
      [],
      {},
    )
    expect(qs.map((q) => [q.property, q.required])).toEqual([
      ['/source/account/currency', true],
      ['/source/fieldMap/bookingDate', false],
      ['/source/fieldMap/valueDate', false],
    ])
  })
  it('is stateless: the same inputs give the same plan', () => {
    const a = planInterview({ manifest: byId('csv'), prefill, answers: { '/pipeline': 'x' } })
    const b = planInterview({ manifest: byId('csv'), prefill, answers: { '/pipeline': 'x' } })
    expect(a).toEqual(b)
  })
})

describe('engine choice', () => {
  const manifests: ConnectorManifest[] = [
    { ...byId('csv'), interface: 'file' },
    { ...ledgerFileManifest, interface: 'file', domain: 'ledger' },
    { ...byId('rest'), interface: 'api' },
  ]
  it('one question with interface and domain on each option', () => {
    const q = engineQuestion(manifests)
    expect(q).toMatchObject({
      property: '/source/type',
      kind: 'choice',
      required: true,
      group: 'engine',
    })
    expect(q.options).toEqual([
      {
        value: 'csv',
        label: manifests[0]?.displayName,
        description: manifests[0]?.description,
        interface: 'file',
      },
      {
        value: 'ledger-file',
        label: manifests[1]?.displayName,
        description: manifests[1]?.description,
        interface: 'file',
        domain: 'ledger',
      },
      {
        value: 'rest',
        label: manifests[2]?.displayName,
        description: manifests[2]?.description,
        interface: 'api',
      },
    ])
  })
  it('filters by interface and picks by answer', () => {
    expect(engineQuestion(manifests, { interface: 'file' }).options?.map((o) => o.value)).toEqual([
      'csv',
      'ledger-file',
    ])
    expect(pickManifest(manifests, { '/source/type': 'rest' })?.id).toBe('rest')
    expect(pickManifest(manifests, {})).toBeUndefined()
  })
})
