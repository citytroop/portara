import type { AuthConfig } from '../config.js'
import type { FetchLike, HttpRequest } from '../http/request.js'

import { apiKeyStrategy } from './api-key.js'
import { bearerStrategy } from './bearer.js'
import { jwtRs256Strategy } from './jwt-rs256.js'
import { oauth2ClientCredentialsStrategy } from './oauth2-client-credentials.js'
import { signedBearerStrategy } from './signed-bearer.js'

/** Applies credentials to an outgoing request (headers, query, or both). */
export interface AuthStrategy {
  apply(req: HttpRequest): Promise<HttpRequest>
}

export interface AuthDeps {
  fetch: FetchLike
  now: () => Date
  readFile: (path: string) => Promise<string>
}

export const noAuth: AuthStrategy = { apply: async (r) => r }

export function authStrategy(config: AuthConfig | undefined, deps: AuthDeps): AuthStrategy {
  switch (config?.strategy) {
    case undefined:
    case 'none':
      return noAuth
    case 'api-key':
      return apiKeyStrategy(config)
    case 'bearer':
      return bearerStrategy(config.token)
    case 'signed-bearer':
      return signedBearerStrategy(config, deps)
    case 'oauth2-client-credentials':
      return oauth2ClientCredentialsStrategy(config, deps)
    case 'jwt-rs256':
      return jwtRs256Strategy(config, deps)
  }
}
