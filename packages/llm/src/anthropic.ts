import Anthropic, {
  APIConnectionError,
  APIError,
  AuthenticationError,
  BadRequestError,
  PermissionDeniedError,
  RateLimitError,
} from '@anthropic-ai/sdk'

import type { Usage } from './ledger.js'
import type { ClassifyProvider, ClassifyRequest, ClassifyResponse } from './provider.js'
import type { RawAnswer } from './schema.js'

import {
  AuthRequiredError,
  LlmConfigError,
  ProviderRefusalError,
  ProviderUnavailableError,
} from './errors.js'

export interface AnthropicProviderOptions {
  /** The model the caller built the step for; each request's `req.model` is what is sent (the cache key names it). */
  model: string
  apiKey?: string
  /** test seam: the SDK's `fetch` option */
  fetch?: typeof globalThis.fetch
  /** default 16000: room for thinking plus ~100 answers, still safe for a non-streaming request */
  maxTokens?: number
}

const DEFAULT_MAX_TOKENS = 16000
/** The scalar `fallbacks: 'default'` form; the array form takes a different header. */
const FALLBACK_BETA = 'server-side-fallback-2026-07-01'
const AUTH_INSTRUCTIONS = 'Set ANTHROPIC_API_KEY, or apiKey: ${env.NAME} on the llm-classify step'

/** Haiku models have safeguard refusals with no server-side fallback. */
export function supportsRefusalFallback(model: string): boolean {
  return !model.startsWith('claude-haiku')
}

/** The fields this provider reads, common to `Message` and `BetaMessage`. */
interface ReplyView {
  stop_reason: string | null
  stop_details: { category: string | null } | null
  content: readonly { type: string; text?: string }[]
  usage: {
    input_tokens: number
    output_tokens: number
    cache_read_input_tokens: number | null
    cache_creation_input_tokens: number | null
  }
}

/**
 * Throws AuthRequiredError at construction when neither apiKey nor
 * process.env.ANTHROPIC_API_KEY (read by the SDK) is set — the caller
 * constructs it lazily, on the first cache miss.
 */
export function createAnthropicProvider(opts: AnthropicProviderOptions): ClassifyProvider {
  const key = opts.apiKey ?? process.env['ANTHROPIC_API_KEY']
  if (key === undefined || key === '') {
    throw new AuthRequiredError('Anthropic API key missing or rejected', AUTH_INSTRUCTIONS)
  }
  const client = new Anthropic({
    // Pinned so the SDK reads no credential (ANTHROPIC_AUTH_TOKEN) or endpoint (ANTHROPIC_BASE_URL) from the env.
    apiKey: key,
    baseURL: 'https://api.anthropic.com',
    ...(opts.fetch !== undefined ? { fetch: opts.fetch } : {}),
    maxRetries: 2,
    // Off, so no ANTHROPIC_OPEN_TELEMETRY_* variable (traces content mode included) can export prompt text.
    openTelemetry: false,
  })
  const maxTokens = opts.maxTokens ?? DEFAULT_MAX_TOKENS

  async function send(req: ClassifyRequest): Promise<ReplyView> {
    const base = {
      model: req.model,
      max_tokens: maxTokens,
      system: [
        { type: 'text' as const, text: req.system, cache_control: { type: 'ephemeral' as const } },
      ],
      messages: [{ role: 'user' as const, content: req.user }],
      output_config: {
        effort: 'low' as const,
        format: { type: 'json_schema' as const, schema: req.schema },
      },
    }
    // `fallbacks` exists only on the beta Messages params in the installed SDK.
    if (supportsRefusalFallback(req.model)) {
      return client.beta.messages.create({ ...base, betas: [FALLBACK_BETA], fallbacks: 'default' })
    }
    return client.messages.create(base)
  }

  return {
    kind: 'anthropic',
    async classify(req: ClassifyRequest): Promise<ClassifyResponse> {
      let reply: ReplyView
      try {
        reply = await send(req)
      } catch (e) {
        throw mapError(e)
      }
      if (reply.stop_reason === 'refusal') {
        throw new ProviderRefusalError(reply.stop_details?.category ?? null)
      }
      const usage: Usage = {
        inputTokens: reply.usage.input_tokens,
        outputTokens: reply.usage.output_tokens,
        cacheReadTokens: reply.usage.cache_read_input_tokens ?? 0,
        cacheWriteTokens: reply.usage.cache_creation_input_tokens ?? 0,
      }
      return {
        answers: parseAnswers(reply),
        usage,
        truncated: reply.stop_reason === 'max_tokens',
      }
    },
  }
}

/**
 * The last text block as `{ answers: [...] }`; anything else is no answer, not a throw.
 * Last, not first: on a server-side fallback the declined model's partial text comes
 * before the `fallback` block and the fallback model's complete answer after it.
 */
function parseAnswers(reply: ReplyView): RawAnswer[] {
  const text = reply.content.findLast((b) => b.type === 'text')?.text
  if (text === undefined) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return []
  }
  if (typeof parsed !== 'object' || parsed === null) return []
  const answers = (parsed as { answers?: unknown }).answers
  return Array.isArray(answers) ? (answers as RawAnswer[]) : []
}

function mapError(e: unknown): unknown {
  if (e instanceof AuthenticationError || e instanceof PermissionDeniedError) {
    return new AuthRequiredError('Anthropic API key missing or rejected', AUTH_INSTRUCTIONS)
  }
  if (e instanceof BadRequestError) return new LlmConfigError(e.message)
  // APIConnectionTimeoutError is an APIConnectionError: network failures and timeouts, no status.
  if (e instanceof APIConnectionError) return new ProviderUnavailableError(e.message, undefined)
  if (e instanceof RateLimitError) return new ProviderUnavailableError(e.message, e.status)
  if (e instanceof APIError) {
    const status = e.status
    if (status !== undefined && (status >= 500 || status === 408)) {
      return new ProviderUnavailableError(e.message, status)
    }
    // any other 4xx (unknown model, payload too large, ...) is the recipe's to fix
    return new LlmConfigError(e.message)
  }
  return e
}
