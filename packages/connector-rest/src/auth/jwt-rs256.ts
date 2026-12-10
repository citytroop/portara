import type { AuthConfig } from '../config.js'
import type { AuthDeps, AuthStrategy } from './strategy.js'

import { signJwtRs256 } from './jwt.js'

export function jwtRs256Strategy(
  c: Extract<AuthConfig, { strategy: 'jwt-rs256' }>,
  deps: AuthDeps,
): AuthStrategy {
  let pem: string | undefined
  return {
    async apply(req) {
      pem ??= c.privateKey ?? (await deps.readFile(c.privateKeyPath as string))
      const iat = Math.floor(deps.now().getTime() / 1000)
      const claims = {
        iss: c.issuer,
        aud: c.audience,
        iat,
        exp: iat + (c.ttlSeconds ?? 3600),
        ...(c.claims ?? {}),
      }
      const token = signJwtRs256(claims, pem, c.keyId ? { kid: c.keyId } : {})
      return { ...req, headers: { ...req.headers, authorization: `Bearer ${token}` } }
    },
  }
}
