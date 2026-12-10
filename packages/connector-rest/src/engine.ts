import {
  type AuthFlow,
  type ConnectorManifest,
  type Cursor,
  type EngineContext,
  type SourceBatch,
  type SourceEngine,
  type SourceEngineModule,
  type StreamDescriptor,
} from '@portara-io/core'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { AuthStrategy } from './auth/strategy.js'
import type {
  AuthConfig,
  CacheConfig,
  IncrementalConfig,
  RateLimitConfig,
  RestConfig,
  RestStreamConfig,
  RetryConfig,
} from './config.js'
import type { FetchLike } from './http/request.js'
import type { ReadPlan, StreamPlan, WindowSpec } from './plan.js'

import { authStrategy } from './auth/strategy.js'
import { ResponseCache } from './cache/response-cache.js'
import { ConfigError } from './errors.js'
import { HttpClient } from './http/client.js'
import { manifest } from './manifest.js'
import { RateLimiter } from './ratelimit/limiter.js'
import { RestReader } from './reader.js'
import { parseDuration } from './util/duration.js'

/** The shared HTTP machinery a profile's `plan()` may use (e.g. to list accounts). */
export interface RestRuntime {
  http: HttpClient
  cache: ResponseCache
  limiter: RateLimiter
}

/** The generic blocks a profile's config carries; defaults apply when absent. */
export interface RestHttpBlocks {
  /** An `AuthConfig` to build a strategy from, or a ready-made strategy (e.g. a session bearer). */
  auth?: AuthConfig | AuthStrategy
  cache?: CacheConfig
  rateLimit?: RateLimitConfig
  retry?: RetryConfig
}

/**
 * What a REST profile contributes: a manifest, the plan of what to read and the
 * generic HTTP blocks of its config. Domain profiles implement it
 * and get pagination, caching, budgets, keys and cursors for free.
 */
export interface RestProfile<C> {
  manifest: ConnectorManifest
  /** Build the plan; may read sessions from `ctx.workDir` and throw `AuthRequiredError`. */
  plan(config: C, ctx: EngineContext, runtime: RestRuntime): Promise<ReadPlan>
  http(config: C, ctx: EngineContext): RestHttpBlocks
  /** The profile's interactive auth flow, passed through to the module for `portara auth`. */
  auth?: AuthFlow<C>
}

/** Injectable side effects; every default is the real one. */
export interface RestDeps {
  fetch: FetchLike
  sleep: (ms: number) => Promise<void>
  readFile: (path: string) => Promise<string>
  random: () => number
}

/** Cache and budget counters for the CLI's extract report; not part of the core contract. */
export interface RestStats {
  cache: { hits: number; misses: number; writes: number }
  rateLimit: { usage: Record<string, number> }
}

export interface RestSourceEngine extends SourceEngine {
  stats(): RestStats
}

export interface RestEngineModule<C> extends SourceEngineModule<C> {
  create(config: C, ctx: EngineContext): RestSourceEngine
}

const DEFAULT_RETRY = { maxAttempts: 5, baseDelayMs: 500, maxDelayMs: 30_000 }

const isAuthStrategy = (a: AuthConfig | AuthStrategy | undefined): a is AuthStrategy =>
  typeof (a as AuthStrategy | undefined)?.apply === 'function'

/**
 * The real side effects. Exported so a profile that builds its own client
 * (e.g. a consent flow's token endpoint) uses the same ones as its engine.
 */
export function defaultRestDeps(): RestDeps {
  return {
    fetch: (url, init) => globalThis.fetch(url, init),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    readFile: (path) => readFile(path, 'utf8'),
    random: Math.random,
  }
}

/** Builds a source engine module around a profile: runtime wiring, lazy plan, reader. */
export function createRestEngine<C>(
  profile: RestProfile<C>,
  deps: Partial<RestDeps> = {},
): RestEngineModule<C> {
  const base = defaultRestDeps()
  const d: RestDeps = {
    fetch: deps.fetch ?? base.fetch,
    sleep: deps.sleep ?? base.sleep,
    readFile: deps.readFile ?? base.readFile,
    random: deps.random ?? base.random,
  }

  return {
    manifest: profile.manifest,
    ...(profile.auth !== undefined ? { auth: profile.auth } : {}),
    create(config: C, ctx: EngineContext): RestSourceEngine {
      const blocks = profile.http(config, ctx)
      const now = () => ctx.now()
      const dir = join(ctx.workDir, 'cache', ctx.sourceId)

      const cache = new ResponseCache(dir, {
        mode: blocks.cache?.mode ?? 'read-through',
        ttlMs: parseDuration(blocks.cache?.ttl ?? '12h'),
        now,
      })
      const limiter = new RateLimiter({
        ledgerPath: join(dir, 'budget.json'),
        ...(blocks.rateLimit?.maxCallsPerDay !== undefined
          ? { maxCallsPerDay: blocks.rateLimit.maxCallsPerDay }
          : {}),
        ...(blocks.rateLimit?.minIntervalMs !== undefined
          ? { minIntervalMs: blocks.rateLimit.minIntervalMs }
          : {}),
        now,
        sleep: d.sleep,
      })
      const http = new HttpClient({
        fetch: d.fetch,
        retry: {
          maxAttempts: blocks.retry?.maxAttempts ?? DEFAULT_RETRY.maxAttempts,
          baseDelayMs: blocks.retry?.baseDelayMs ?? DEFAULT_RETRY.baseDelayMs,
          maxDelayMs: blocks.retry?.maxDelayMs ?? DEFAULT_RETRY.maxDelayMs,
        },
        now,
        sleep: d.sleep,
        logger: ctx.logger,
        cache,
        limiter,
        auth: isAuthStrategy(blocks.auth)
          ? blocks.auth
          : authStrategy(blocks.auth, { fetch: d.fetch, now, readFile: d.readFile }),
        random: d.random,
      })
      const runtime: RestRuntime = { http, cache, limiter }

      // The plan is built once, on first use: `create()` never throws for auth
      // reasons, so AuthRequiredError surfaces from discover()/read() where the
      // CLI can report it with instructions.
      let reader: Promise<RestReader> | undefined
      const planOnce = (): Promise<RestReader> =>
        (reader ??= profile
          .plan(config, ctx, runtime)
          .then((plan) => new RestReader(plan, ctx, runtime))
          .catch((err: unknown) => {
            // A failed plan is not cached: `portara auth` can fix the cause and
            // the next discover()/read() re-plans instead of replaying the error.
            reader = undefined
            throw err
          }))

      return {
        async discover(): Promise<StreamDescriptor[]> {
          return (await planOnce()).discover()
        },
        read(stream: StreamDescriptor, cursor?: Cursor): AsyncIterable<SourceBatch> {
          return (async function* () {
            yield* (await planOnce()).read(stream, cursor)
          })()
        },
        stats: () => ({ cache: cache.stats(), rateLimit: { usage: limiter.usage() } }),
      }
    },
  }
}

/**
 * An incremental stream with no declared overlap gets one day: the batch cursor
 * is the running maximum, and an API that does not return rows in cursor order
 * would otherwise lose the rows below that maximum on a resume.
 */
const DEFAULT_OVERLAP_MS = 86_400_000

function windowSpec(
  stream: RestStreamConfig,
  incremental: IncrementalConfig | undefined,
  isIncremental: boolean,
): WindowSpec {
  const overlapMs =
    incremental?.overlap !== undefined
      ? parseDuration(incremental.overlap)
      : incremental?.overlapDays !== undefined
        ? incremental.overlapDays * 86_400_000
        : isIncremental
          ? DEFAULT_OVERLAP_MS
          : 0
  const spec: WindowSpec = {
    format: stream.window?.format ?? 'date',
    zone: stream.window?.zone ?? 'utc',
    overlapMs,
  }
  const start = stream.window?.start ?? incremental?.start
  if (start !== undefined) spec.start = start
  return spec
}

function streamPlan(stream: RestStreamConfig, config: RestConfig): StreamPlan {
  const cursorField = stream.cursorField ?? config.incremental?.cursorField
  const keyFields = stream.keyFields ?? config.key?.fields
  const descriptor: StreamDescriptor = {
    name: stream.name,
    supportsIncremental: cursorField !== undefined,
  }
  if (cursorField !== undefined) descriptor.cursorField = cursorField
  if (keyFields !== undefined) descriptor.keyFields = keyFields

  const plan: StreamPlan = {
    descriptor,
    requests: [{ request: stream.request, bucket: stream.name, vars: {} }],
    records: stream.records ?? '$',
    pagination: config.pagination,
    key:
      keyFields !== undefined ? { kind: 'natural', fields: keyFields } : { kind: 'content-hash' },
    window: windowSpec(stream, config.incremental, cursorField !== undefined),
    retainRaw: stream.retainRaw ?? false,
  }
  if (cursorField !== undefined) plan.cursorField = cursorField
  return plan
}

/** The generic profile: one request per configured stream, no domain knowledge. */
export function restEngineProfile(): RestProfile<RestConfig> {
  return {
    manifest,
    plan: async (config) => {
      if (config.key?.strategy !== undefined) {
        throw new ConfigError(
          `key strategy "${config.key.strategy}" is not implemented by the generic rest engine; declare key.fields, or use a profile that owns that strategy`,
        )
      }
      return {
        baseUrl: config.baseUrl,
        streams: config.streams.map((s) => streamPlan(s, config)),
      }
    },
    http: (config) => ({
      ...(config.auth !== undefined ? { auth: config.auth } : {}),
      ...(config.cache !== undefined ? { cache: config.cache } : {}),
      ...(config.rateLimit !== undefined ? { rateLimit: config.rateLimit } : {}),
      ...(config.retry !== undefined ? { retry: config.retry } : {}),
    }),
  }
}

/** The `type: rest` engine: declarative REST extraction straight from YAML. */
export const restEngine: RestEngineModule<RestConfig> = createRestEngine(restEngineProfile())
