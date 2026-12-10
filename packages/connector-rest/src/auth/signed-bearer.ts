import { createPrivateKey, type KeyObject, sign } from 'node:crypto'

import type { AuthConfig } from '../config.js'
import type { AuthDeps, AuthStrategy } from './strategy.js'

import { ConfigError } from '../errors.js'
import { toUrl } from '../http/request.js'

type SignedBearerConfig = Extract<AuthConfig, { strategy: 'signed-bearer' }>

const DEFAULT_TIMESTAMP_HEADER = 'X-Timestamp'
const DEFAULT_SIGNATURE_HEADER = 'X-Signature'

function loadKey(pem: string): KeyObject {
  // A PEM pasted into a single-line env var arrives with literal "\n" sequences.
  const text = pem.replace(/\\n/g, '\n').trim()
  if (!text.includes('-----BEGIN')) {
    throw new ConfigError(
      'signed-bearer: the private key is not PEM text (expected "-----BEGIN PRIVATE KEY-----"); point privateKeyPath at the PEM file or put the PEM in privateKey',
    )
  }
  if (/-----BEGIN ENCRYPTED PRIVATE KEY-----/.test(text) || /Proc-Type:.*ENCRYPTED/.test(text)) {
    throw new ConfigError(
      'signed-bearer: the private key is encrypted; export an unencrypted Ed25519 PEM (openssl genpkey -algorithm ed25519)',
    )
  }
  let key: KeyObject
  try {
    key = createPrivateKey(text)
  } catch (e) {
    throw new ConfigError(
      `signed-bearer: the private key could not be parsed as a PEM Ed25519 key (${(e as Error).message})`,
    )
  }
  if (key.asymmetricKeyType !== 'ed25519') {
    throw new ConfigError(
      `signed-bearer: the private key is ${key.asymmetricKeyType ?? 'unknown'}, not Ed25519; generate an Ed25519 key (openssl genpkey -algorithm ed25519)`,
    )
  }
  return key
}

/**
 * Bearer API key plus an Ed25519 signature over `timestamp + METHOD + path +
 * query + body`. The signed query and body mirror what the HTTP client puts on
 * the wire. The header names default to `X-Timestamp` / `X-Signature`; a
 * provider that expects other names sets `timestampHeader` / `signatureHeader`.
 */
export function signedBearerStrategy(c: SignedBearerConfig, deps: AuthDeps): AuthStrategy {
  let key: KeyObject | undefined
  const timestampHeader = c.timestampHeader ?? DEFAULT_TIMESTAMP_HEADER
  const signatureHeader = c.signatureHeader ?? DEFAULT_SIGNATURE_HEADER
  return {
    async apply(req) {
      if (key === undefined) {
        if (c.privateKey === undefined && c.privateKeyPath === undefined) {
          throw new ConfigError('signed-bearer: set privateKeyPath or privateKey')
        }
        key = loadKey(c.privateKey ?? (await deps.readFile(c.privateKeyPath as string)))
      }
      const u = new URL(toUrl(req))
      // Must match http/client.ts body serialization byte for byte.
      const body =
        req.body !== undefined
          ? JSON.stringify(req.body)
          : req.form !== undefined
            ? new URLSearchParams(req.form).toString()
            : ''
      const timestamp = String(deps.now().getTime())
      const message = `${timestamp}${req.method.toUpperCase()}${u.pathname}${u.search.slice(1)}${body}`
      const signature = sign(null, Buffer.from(message), key).toString('base64')
      return {
        ...req,
        headers: {
          ...req.headers,
          authorization: `Bearer ${c.token}`,
          [timestampHeader]: timestamp,
          [signatureHeader]: signature,
        },
      }
    },
  }
}
