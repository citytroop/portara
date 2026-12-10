import type { AuthStrategy } from './strategy.js'

export function bearerStrategy(token: string): AuthStrategy {
  return {
    apply: async (req) => ({
      ...req,
      headers: { ...req.headers, authorization: `Bearer ${token}` },
    }),
  }
}
