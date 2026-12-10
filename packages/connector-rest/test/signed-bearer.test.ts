import { generateKeyPairSync, verify } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import { signedBearerStrategy } from '../src/auth/signed-bearer.js'
import { ConfigError } from '../src/errors.js'
import { type HttpRequest, toUrl } from '../src/http/request.js'

// NOTE for developers and AI agents: the key pair is generated for each test run. Do not
// write a key into this file, not even a throwaway one: secret scanners flag it.
const pair = generateKeyPairSync('ed25519')
const PRIVATE_PEM = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const publicKey = pair.publicKey
const NOW = new Date('2026-11-18T10:00:00.000Z')
const TS = String(NOW.getTime())

const deps = (readFile: (p: string) => Promise<string> = async () => PRIVATE_PEM) => ({
  fetch: (() => Promise.reject(new Error('no network'))) as never,
  now: () => NOW,
  readFile,
})
const cfg = { strategy: 'signed-bearer' as const, token: 'k', privateKey: PRIVATE_PEM }

function expectSigned(out: HttpRequest, message: string, sigHeader = 'X-Signature') {
  const sig = out.headers?.[sigHeader] as string
  expect(sig).toBeTypeOf('string')
  expect(verify(null, Buffer.from(message), publicKey, Buffer.from(sig, 'base64'))).toBe(true)
}

// NOTE for developers and AI agents: the host below is a placeholder (example.com is
// reserved for documentation). This test never calls the network. Keep real company,
// bank and service names out of this repository's tests, fixtures and documents.
describe('signed-bearer auth', () => {
  it('signs a GET with no query and no body', async () => {
    const req: HttpRequest = {
      method: 'GET',
      url: 'https://sandbox.api.example.com/api/1.0/accounts',
    }
    const out = await signedBearerStrategy(cfg, deps()).apply(req)
    expect(out.headers?.['authorization']).toBe('Bearer k')
    expect(out.headers?.['X-Timestamp']).toBe(TS)
    expectSigned(out, `${TS}GET/api/1.0/accounts`)
    expect(req.headers).toBeUndefined()
  })

  it('signs repeated and encoded query params exactly as the wire sends them', async () => {
    const req: HttpRequest = {
      method: 'GET',
      url: 'https://api.example.com/api/1.0/transactions',
      query: { account: 'a', state: ['completed', 'pending'], from: '2026-01-01T00:00:00Z' },
    }
    const query = new URL(toUrl(req)).search.slice(1)
    expect(query).toContain('from=2026-01-01T00:00:00Z')
    expect(query).toContain('state=completed&state=pending')
    const out = await signedBearerStrategy(cfg, deps()).apply(req)
    expectSigned(out, `${TS}GET/api/1.0/transactions${query}`)
  })

  it('signs a JSON body minified', async () => {
    const req: HttpRequest = {
      method: 'POST',
      url: 'https://api.example.com/api/1.0/counterparty',
      body: { name: 'John' },
    }
    const out = await signedBearerStrategy(cfg, deps()).apply(req)
    expectSigned(out, `${TS}POST/api/1.0/counterparty{"name":"John"}`)
  })

  it('signs a form body as the urlencoded string', async () => {
    const req: HttpRequest = {
      method: 'POST',
      url: 'https://api.example.com/api/1.0/x',
      form: { a: 'b c', d: 'e&f' },
    }
    const out = await signedBearerStrategy(cfg, deps()).apply(req)
    expectSigned(out, `${TS}POST/api/1.0/xa=b+c&d=e%26f`)
  })

  it('reads the key from privateKeyPath via deps.readFile', async () => {
    const paths: string[] = []
    const strategy = signedBearerStrategy(
      { strategy: 'signed-bearer', token: 'k', privateKeyPath: '/keys/p.pem' },
      deps(async (p) => {
        paths.push(p)
        return PRIVATE_PEM
      }),
    )
    const req: HttpRequest = { method: 'GET', url: 'https://h/api/1.0/a' }
    expectSigned(await strategy.apply(req), `${TS}GET/api/1.0/a`)
    expectSigned(await strategy.apply(req), `${TS}GET/api/1.0/a`)
    expect(paths).toEqual(['/keys/p.pem'])
  })

  it('accepts a privateKey with literal \\n', async () => {
    const strategy = signedBearerStrategy(
      { ...cfg, privateKey: PRIVATE_PEM.trim().replace(/\n/g, '\\n') },
      deps(),
    )
    expectSigned(
      await strategy.apply({ method: 'GET', url: 'https://h/api/1.0/a' }),
      `${TS}GET/api/1.0/a`,
    )
  })

  it('custom header names are used when configured', async () => {
    const strategy = signedBearerStrategy(
      { ...cfg, timestampHeader: 'X-Ts', signatureHeader: 'X-Sig' },
      deps(),
    )
    const out = await strategy.apply({ method: 'GET', url: 'https://h/api/1.0/a' })
    expect(out.headers?.['X-Ts']).toBe(TS)
    expect(out.headers?.['X-Timestamp']).toBeUndefined()
    expect(out.headers?.['X-Signature']).toBeUndefined()
    expectSigned(out, `${TS}GET/api/1.0/a`, 'X-Sig')
  })

  it('defaults to the neutral X-Timestamp and X-Signature header names', async () => {
    const out = await signedBearerStrategy(cfg, deps()).apply({
      method: 'GET',
      url: 'https://h/api/1.0/a',
    })
    expect(Object.keys(out.headers ?? {}).sort()).toEqual(
      ['X-Signature', 'X-Timestamp', 'authorization'].sort(),
    )
    expect(out.headers?.['X-Timestamp']).toBe(TS)
    expectSigned(out, `${TS}GET/api/1.0/a`, 'X-Signature')
  })

  it('rejects an encrypted key, a non-Ed25519 key, and non-PEM text with messages naming the fix', async () => {
    const req: HttpRequest = { method: 'GET', url: 'https://h/api/1.0/a' }
    const encrypted = generateKeyPairSync('ed25519').privateKey.export({
      type: 'pkcs8',
      format: 'pem',
      cipher: 'aes-256-cbc',
      passphrase: 'x',
    }) as string
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
      type: 'pkcs8',
      format: 'pem',
    }) as string
    for (const [privateKey, re] of [
      [encrypted, /encrypted/],
      [rsa, /ed25519/i],
      ['not a key at all', /PEM/],
    ] as const) {
      const p = signedBearerStrategy({ ...cfg, privateKey }, deps()).apply(req)
      await expect(p).rejects.toBeInstanceOf(ConfigError)
      await expect(p).rejects.toThrow(re)
    }
  })
})
