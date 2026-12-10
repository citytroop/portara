import type { JsonObject } from '@portara-io/core'

import { createSign } from 'node:crypto'

const b64url = (s: string) => Buffer.from(s, 'utf8').toString('base64url')

export function signJwtRs256(
  claims: JsonObject,
  privateKeyPem: string,
  header: JsonObject = {},
): string {
  const h = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', ...header }))
  const p = b64url(JSON.stringify(claims))
  const sig = createSign('RSA-SHA256').update(`${h}.${p}`).end().sign(privateKeyPem, 'base64url')
  return `${h}.${p}.${sig}`
}

/** Test helper: decodes header/claims without verifying the signature. */
export function decodeJwt(token: string): { header: JsonObject; claims: JsonObject } {
  const [h = '', p = ''] = token.split('.')
  const dec = (s: string) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8')) as JsonObject
  return { header: dec(h), claims: dec(p) }
}
