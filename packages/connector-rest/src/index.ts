export { manifest } from './manifest.js'
export * from './config.js'

export { authStrategy, noAuth, type AuthDeps, type AuthStrategy } from './auth/strategy.js'
export { signedBearerStrategy } from './auth/signed-bearer.js'
export { decodeJwt, signJwtRs256 } from './auth/jwt.js'
export { sessionBearerStrategy, type SessionBearerOptions } from './auth/session-bearer.js'
export { ResponseCache, type ResponseCacheOptions } from './cache/response-cache.js'
export { maxCursor, type WindowVars, windowFor } from './cursor.js'
export {
  createRestEngine,
  defaultRestDeps,
  restEngine,
  restEngineProfile,
  type RestDeps,
  type RestEngineModule,
  type RestHttpBlocks,
  type RestProfile,
  type RestRuntime,
  type RestSourceEngine,
  type RestStats,
} from './engine.js'
export * from './errors.js'
export { extractRecords, jsonPath } from './extract/jsonpath.js'
export { renderRequest, renderTemplate } from './extract/template.js'
export { type CacheLike, HttpClient, type HttpClientDeps, type LimiterLike } from './http/client.js'
export * from './http/request.js'
export { delayFor, parseRetryAfter } from './http/backoff.js'
export { KeyComputer } from '@portara-io/core'
export { MAX_PAGES, paginator, type Paginator } from './pagination/paginator.js'
export type { KeyStrategy, ReadPlan, RequestPlan, RowPair, StreamPlan, WindowSpec } from './plan.js'
export { RateLimiter, type RateLimiterOptions } from './ratelimit/limiter.js'
export { RestReader } from './reader.js'
export { requireSession, sessionStatus, SessionStore, type AuthSession } from './session/store.js'
export { parseDuration } from './util/duration.js'
