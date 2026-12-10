import type { AuthConfig } from '../config.js'
import type { AuthStrategy } from './strategy.js'

export function apiKeyStrategy(config: Extract<AuthConfig, { strategy: 'api-key' }>): AuthStrategy {
  const { in: where, name, value } = config
  return {
    apply: async (req) =>
      where === 'header'
        ? { ...req, headers: { ...req.headers, [name]: value } }
        : { ...req, query: { ...req.query, [name]: value } },
  }
}
