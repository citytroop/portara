import type { EngineContext } from './engine.js'
import type { JsonObject } from './json.js'

/** Console/prompt/browser-open primitives an interactive auth flow drives through. */
export interface AuthIo {
  print(line: string): void
  prompt(question: string): Promise<string>
  open?(url: string): Promise<void>
}

/** The state of an engine's stored session/credential, as reported by `AuthFlow.status`. */
export interface AuthStatus {
  /**
   * `not-required`: the engine's configured auth mode has no interactive session (e.g. an
   * API key); there is nothing to run or renew.
   */
  state: 'valid' | 'expiring' | 'expired' | 'missing' | 'not-required'
  validUntil?: string
  instructions?: string
  detail?: JsonObject
}

/**
 * An engine's interactive credential/consent step, e.g. an OAuth authorization-code
 * exchange or a provider's consent flow. `run()` drives it (prompts, opens a browser,
 * optionally listens for a redirect) and persists the resulting session; `status()`
 * reports the current session's state without prompting.
 */
export interface AuthFlow<C = unknown> {
  run(
    config: C,
    ctx: EngineContext,
    io: AuthIo,
    opts: { listen: boolean; port?: number },
  ): Promise<AuthStatus>
  status(config: C, ctx: EngineContext): Promise<AuthStatus>
}
