import type { AuthFlow, AuthStatus, EngineContext, SourceEngineModule } from '@portara-io/core'

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { type FixtureEngineConfig, fixtureEngine } from './fixture-engine.js'

/** One hour: how long a session written by `auth.run` stays valid. */
const SESSION_MS = 60 * 60 * 1000

const sessionPath = (ctx: EngineContext): string =>
  join(ctx.workDir, 'auth', `${ctx.sourceId}.json`)

/** What the CLI reads from a failure: `name` selects exit 4, `instructions` is shown to the user. */
class AuthRequiredError extends Error {
  override readonly name = 'AuthRequiredError'
  readonly instructions = 'Run: portara auth <pipeline.yml>'
}

async function status(_config: FixtureEngineConfig, ctx: EngineContext): Promise<AuthStatus> {
  let validUntil: string
  try {
    const body = JSON.parse(await readFile(sessionPath(ctx), 'utf8')) as { validUntil?: unknown }
    if (typeof body.validUntil !== 'string') return { state: 'missing' }
    validUntil = body.validUntil
  } catch {
    return { state: 'missing' }
  }
  const until = new Date(validUntil).getTime()
  // An unreadable date is no session at all, never a valid one.
  if (Number.isNaN(until) || until <= ctx.now().getTime()) return { state: 'expired', validUntil }
  return { state: 'valid', validUntil }
}

const auth: AuthFlow<FixtureEngineConfig> = {
  async run(_config, ctx) {
    const validUntil = new Date(ctx.now().getTime() + SESSION_MS).toISOString()
    const path = sessionPath(ctx)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, JSON.stringify({ validUntil }), { mode: 0o600 })
    return { state: 'valid', validUntil }
  },
  status,
}

/**
 * The fixture engine behind a session check: reading is the fixture engine's own,
 * but `create` fails closed with an `AuthRequiredError` until `auth.run` has stored
 * a session under `<workDir>/auth/<sourceId>.json`. For testing the CLI's auth path
 * without a real consent flow.
 */
export const fixtureAuthEngine: SourceEngineModule<FixtureEngineConfig> = {
  manifest: {
    ...fixtureEngine.manifest,
    id: 'fixture-auth',
    displayName: 'In-memory fixture engine with an auth step',
  },
  auth,
  async create(config, ctx) {
    const current = await status(config, ctx)
    if (current.state !== 'valid') {
      throw new AuthRequiredError(`fixture-auth session is ${current.state}`)
    }
    return fixtureEngine.create(config, ctx)
  },
}
