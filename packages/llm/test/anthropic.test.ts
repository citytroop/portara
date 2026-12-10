import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  AuthRequiredError,
  createAnthropicProvider,
  supportsRefusalFallback,
  type ClassifyProvider,
  type ClassifyRequest,
} from '../src/index.js'

interface Call {
  url: string
  headers: Headers
  body: Record<string, unknown>
}

/** A fake fetch that records each request and returns canned Messages API replies. */
function fakeFetch(reply: { status: number; body: unknown; headers?: Record<string, string> }): {
  f: typeof globalThis.fetch
  calls: Call[]
} {
  const calls: Call[] = []
  const f = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : input.toString()
    calls.push({
      url,
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    })
    return Promise.resolve(
      new Response(JSON.stringify(reply.body), {
        status: reply.status,
        headers: { 'content-type': 'application/json', ...reply.headers },
      }),
    )
  }
  return { f: f as typeof globalThis.fetch, calls }
}

const OK = {
  id: 'm',
  type: 'message',
  role: 'assistant',
  model: 'claude-opus-5-5',
  stop_reason: 'end_turn',
  stop_sequence: null,
  stop_details: null,
  content: [
    {
      type: 'text',
      text: JSON.stringify({
        answers: [
          {
            index: 0,
            categoryGroup: 'G',
            category: 'C',
            categoryDetail: null,
            confidence: 0.9,
            note: 'n',
            flags: [],
          },
        ],
      }),
    },
  ],
  usage: {
    input_tokens: 10,
    output_tokens: 5,
    cache_read_input_tokens: 3,
    cache_creation_input_tokens: 2,
  },
}

const REQ: ClassifyRequest = {
  model: 'claude-opus-5-5',
  system: 'SYSTEM PROMPT',
  user: '{"index":0,"description":"TESCO"}',
  schema: {
    type: 'object',
    properties: { answers: { type: 'array' } },
    required: ['answers'],
  },
  items: [{ description: 'TESCO' }],
}

function provider(body: unknown, status = 200): ClassifyProvider {
  const { f } = fakeFetch({ status, body })
  return createAnthropicProvider({ model: 'claude-opus-5-5', apiKey: 'k', fetch: f })
}

/** An error reply; `retry-after-ms` keeps the SDK's own retries (maxRetries 2) from waiting on backoff. */
function failing(status: number, type: string): { p: ClassifyProvider; calls: Call[] } {
  const { f, calls } = fakeFetch({
    status,
    body: { type: 'error', error: { type, message: `fake ${type}` } },
    headers: { 'retry-after-ms': '1' },
  })
  return { p: createAnthropicProvider({ model: 'claude-opus-5-5', apiKey: 'k', fetch: f }), calls }
}

describe('createAnthropicProvider', () => {
  it('sends system with cache_control, effort low, the schema as output format, and fallbacks only off Haiku', async () => {
    const { f, calls } = fakeFetch({ status: 200, body: OK })
    const p = createAnthropicProvider({ model: 'claude-opus-5-5', apiKey: 'k', fetch: f })
    expect(p.kind).toBe('anthropic')
    const res = await p.classify(REQ)
    expect(res.answers[0]?.category).toBe('C')
    expect(res.truncated).toBe(false)
    expect(res.usage).toEqual({
      inputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 3,
      cacheWriteTokens: 2,
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url.startsWith('https://api.anthropic.com/')).toBe(true)
    const body = calls[0]?.body as Record<string, any>
    expect(body.model).toBe('claude-opus-5-5')
    expect(body.max_tokens).toBe(16000)
    expect(body.system).toEqual([
      { type: 'text', text: 'SYSTEM PROMPT', cache_control: { type: 'ephemeral' } },
    ])
    expect(body.messages).toEqual([{ role: 'user', content: REQ.user }])
    expect(body.output_config.effort).toBe('low')
    expect(body.output_config.format).toEqual({ type: 'json_schema', schema: REQ.schema })
    expect(JSON.stringify(body.output_config.format)).toContain('"answers"')
    expect(body.thinking).toBeUndefined()
    expect(body.fallbacks).toBe('default')
    expect(calls[0]?.headers.get('anthropic-beta')).toContain('server-side-fallback-2026-07-01')

    const h = fakeFetch({ status: 200, body: OK })
    await createAnthropicProvider({ model: 'claude-haiku-5-5', apiKey: 'k', fetch: h.f }).classify({
      ...REQ,
      model: 'claude-haiku-5-5',
    })
    expect(h.calls[0]?.body.fallbacks).toBeUndefined()
    expect(h.calls[0]?.headers.get('anthropic-beta')).toBeNull()
    expect(h.calls[0]?.body.model).toBe('claude-haiku-5-5')
  })

  it('honours maxTokens', async () => {
    const { f, calls } = fakeFetch({ status: 200, body: OK })
    await createAnthropicProvider({
      model: 'claude-opus-5-5',
      apiKey: 'k',
      fetch: f,
      maxTokens: 1000,
    }).classify(REQ)
    expect(calls[0]?.body.max_tokens).toBe(1000)
  })

  it('maps a refusal, a 429 and a 401, and flags max_tokens as truncated', async () => {
    await expect(
      provider({
        ...OK,
        stop_reason: 'refusal',
        content: [],
        stop_details: { type: 'refusal', category: 'cyber', explanation: null },
      }).classify(REQ),
    ).rejects.toMatchObject({ name: 'ProviderRefusalError', category: 'cyber' })
    await expect(
      provider({ ...OK, stop_reason: 'refusal', content: [], stop_details: null }).classify(REQ),
    ).rejects.toMatchObject({ name: 'ProviderRefusalError', category: null })

    const r429 = failing(429, 'rate_limit_error')
    await expect(r429.p.classify(REQ)).rejects.toMatchObject({
      name: 'ProviderUnavailableError',
      status: 429,
    })
    expect(r429.calls).toHaveLength(3) // the SDK's own retries: maxRetries 2

    const r401 = failing(401, 'authentication_error')
    const err = await r401.p.classify(REQ).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(AuthRequiredError)
    expect(err).toMatchObject({
      name: 'AuthRequiredError',
      message: 'Anthropic API key missing or rejected',
      instructions: 'Set ANTHROPIC_API_KEY, or apiKey: ${env.NAME} on the llm-classify step',
    })
    expect(r401.calls).toHaveLength(1)

    const res = await provider({ ...OK, stop_reason: 'max_tokens' }).classify(REQ)
    expect(res.truncated).toBe(true)
    expect(res.answers).toHaveLength(1)
  })

  it('maps a 403 to AuthRequiredError, a 400 to ConfigError and a 5xx or network failure to ProviderUnavailableError', async () => {
    await expect(failing(403, 'permission_error').p.classify(REQ)).rejects.toMatchObject({
      name: 'AuthRequiredError',
    })
    await expect(failing(400, 'invalid_request_error').p.classify(REQ)).rejects.toMatchObject({
      name: 'ConfigError',
      message: expect.stringContaining('fake invalid_request_error') as string,
    })
    await expect(failing(500, 'api_error').p.classify(REQ)).rejects.toMatchObject({
      name: 'ProviderUnavailableError',
      status: 500,
    })
    await expect(failing(529, 'overloaded_error').p.classify(REQ)).rejects.toMatchObject({
      name: 'ProviderUnavailableError',
      status: 529,
    })
    let attempts = 0
    const down = ((): Promise<Response> => {
      attempts++
      return Promise.reject(new TypeError('fetch failed'))
    }) as typeof globalThis.fetch
    await expect(
      createAnthropicProvider({ model: 'claude-opus-5-5', apiKey: 'k', fetch: down }).classify(REQ),
    ).rejects.toMatchObject({ name: 'ProviderUnavailableError', status: undefined })
    expect(attempts).toBe(3)
  })

  it("on a fallback-served reply, reads the fallback model's answer after the fallback block", async () => {
    const { f, calls } = fakeFetch({
      status: 200,
      body: {
        ...OK,
        content: [
          { type: 'text', text: '{"ans' },
          {
            type: 'fallback',
            from: { model: 'claude-opus-5-5' },
            to: { model: 'claude-opus-4-8' },
            trigger: { type: 'refusal', category: 'cyber' },
          },
          OK.content[0],
        ],
      },
    })
    const res = await createAnthropicProvider({
      model: 'claude-opus-5-5',
      apiKey: 'k',
      fetch: f,
    }).classify(REQ)
    expect(calls[0]?.body.fallbacks).toBe('default')
    expect(res.answers).toHaveLength(1)
    expect(res.answers[0]).toMatchObject({ index: 0, categoryGroup: 'G', category: 'C' })
  })

  it('pins the endpoint and the key against the environment', async () => {
    const saved = {
      base: process.env['ANTHROPIC_BASE_URL'],
      token: process.env['ANTHROPIC_AUTH_TOKEN'],
    }
    process.env['ANTHROPIC_BASE_URL'] = 'https://elsewhere.example/'
    process.env['ANTHROPIC_AUTH_TOKEN'] = 'token-from-env'
    try {
      const { f, calls } = fakeFetch({ status: 200, body: OK })
      await createAnthropicProvider({ model: 'claude-opus-5-5', apiKey: 'k', fetch: f }).classify(
        REQ,
      )
      expect(calls[0]?.url.startsWith('https://api.anthropic.com/')).toBe(true)
      // SDK 1.14.0 sends the API key as a bearer credential; the env token must not replace it
      expect(calls[0]?.headers.get('authorization')).toBe('Bearer k')
    } finally {
      if (saved.base === undefined) delete process.env['ANTHROPIC_BASE_URL']
      else process.env['ANTHROPIC_BASE_URL'] = saved.base
      if (saved.token === undefined) delete process.env['ANTHROPIC_AUTH_TOKEN']
      else process.env['ANTHROPIC_AUTH_TOKEN'] = saved.token
    }
  })

  it('text that is not the JSON the schema asked for gives an empty answer list, not a throw', async () => {
    // The model's fault, not the recipe's: the step then marks every item of the call unclassified, note "no answer from the model".
    const res = await provider({ ...OK, content: [{ type: 'text', text: 'not json' }] }).classify(
      REQ,
    )
    expect(res.answers).toEqual([])
    const noArray = await provider({
      ...OK,
      content: [{ type: 'text', text: '{"answers":"x"}' }],
    }).classify(REQ)
    expect(noArray.answers).toEqual([])
    const noText = await provider({ ...OK, content: [] }).classify(REQ)
    expect(noText.answers).toEqual([])
  })

  it('reads null cache counters as zero', async () => {
    const res = await provider({
      ...OK,
      usage: {
        input_tokens: 1,
        output_tokens: 2,
        cache_read_input_tokens: null,
        cache_creation_input_tokens: null,
      },
    }).classify(REQ)
    expect(res.usage).toEqual({
      inputTokens: 1,
      outputTokens: 2,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    })
  })

  describe('without a key', () => {
    let saved: string | undefined
    beforeEach(() => {
      saved = process.env['ANTHROPIC_API_KEY']
    })
    afterEach(() => {
      if (saved === undefined) delete process.env['ANTHROPIC_API_KEY']
      else process.env['ANTHROPIC_API_KEY'] = saved
    })
    it('refuses to start without a key', () => {
      delete process.env['ANTHROPIC_API_KEY']
      expect(() => createAnthropicProvider({ model: 'claude-opus-5-5' })).toThrow(AuthRequiredError)
    })
    it('starts on the environment key when apiKey is omitted', () => {
      process.env['ANTHROPIC_API_KEY'] = 'from-env'
      expect(createAnthropicProvider({ model: 'claude-opus-5-5' }).kind).toBe('anthropic')
    })
  })
})

describe('supportsRefusalFallback', () => {
  it('is false for Haiku models only', () => {
    expect(supportsRefusalFallback('claude-haiku-5-5')).toBe(false)
    expect(supportsRefusalFallback('claude-haiku-4-5')).toBe(false)
    expect(supportsRefusalFallback('claude-opus-5-5')).toBe(true)
    expect(supportsRefusalFallback('claude-sonnet-5-5')).toBe(true)
  })
})
