import { mkdtempSync } from 'node:fs'
import { mkdir, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  type FixtureEngineConfig,
  fixtureAuthEngine,
  makeEngineContext,
  sourceEngineContract,
} from '../src/index.js'

const config: FixtureEngineConfig = {
  streams: [{ name: 'notes', rows: [{ text: 'a' }, { text: 'b' }] }],
}
const auth = fixtureAuthEngine.auth!
const io = { print: () => undefined, prompt: async () => '' }
const freshDir = () => mkdtempSync(join(tmpdir(), 'portara-auth-'))

// The contract opens each engine on a context built from these options, so the
// session is stored for exactly that work dir and source id.
const workDir = freshDir()
const sourceId = 'auth-contract'
await auth.run(config, makeEngineContext({ workDir, sourceId }), io, { listen: false })
sourceEngineContract({ describe, it, expect }, () => ({
  module: fixtureAuthEngine,
  config,
  expectedStreams: ['notes'],
  context: { workDir, sourceId },
}))

describe('fixtureAuthEngine session', () => {
  it('has the id fixture-auth', () => {
    expect(fixtureAuthEngine.manifest.id).toBe('fixture-auth')
  })

  it('reports missing on a fresh work dir', async () => {
    const ctx = makeEngineContext({ workDir: freshDir() })
    expect((await auth.status(config, ctx)).state).toBe('missing')
  })

  it('create rejects with AuthRequiredError before auth.run', async () => {
    const ctx = makeEngineContext({ workDir: freshDir() })
    await expect(Promise.resolve(fixtureAuthEngine.create(config, ctx))).rejects.toMatchObject({
      name: 'AuthRequiredError',
      instructions: 'Run: portara auth <pipeline.yml>',
    })
  })

  it('auth.run stores a one-hour session at mode 0600 and create then succeeds', async () => {
    const now = new Date('2026-01-01T00:00:00Z')
    const ctx = makeEngineContext({ workDir: freshDir(), now: () => now })
    const res = await auth.run(config, ctx, io, { listen: false })
    expect(res).toEqual({ state: 'valid', validUntil: '2026-01-01T01:00:00.000Z' })
    const info = await stat(join(ctx.workDir, 'auth', `${ctx.sourceId}.json`))
    expect(info.mode & 0o777).toBe(0o600)
    expect((await auth.status(config, ctx)).state).toBe('valid')
    const engine = await fixtureAuthEngine.create(config, ctx)
    expect((await engine.discover()).map((s) => s.name)).toEqual(['notes'])
  })

  it('reports expired when validUntil is not after now, and create fails closed', async () => {
    const now = new Date('2026-01-01T00:00:00Z')
    const ctx = makeEngineContext({ workDir: freshDir(), now: () => now })
    await mkdir(join(ctx.workDir, 'auth'))
    await writeFile(
      join(ctx.workDir, 'auth', `${ctx.sourceId}.json`),
      JSON.stringify({ validUntil: '2026-01-01T00:00:00.000Z' }),
    )
    expect((await auth.status(config, ctx)).state).toBe('expired')
    await expect(Promise.resolve(fixtureAuthEngine.create(config, ctx))).rejects.toMatchObject({
      name: 'AuthRequiredError',
    })
  })
})
