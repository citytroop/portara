import { makeEngineContext } from '@portara-io/testkit'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { describe, expect, it } from 'vitest'

import { AuthRequiredError } from '../src/errors.js'
import { requireSession, SessionStore, sessionStatus } from '../src/session/store.js'

async function writeRaw(st: SessionStore, text: string): Promise<void> {
  await mkdir(dirname(st.path()), { recursive: true })
  await writeFile(st.path(), text, 'utf8')
}

const now = () => new Date('2026-09-24T10:00:00Z')
const s = {
  strategy: 'example-consent',
  createdAt: '2026-09-01T00:00:00Z',
  validUntil: '2026-11-30T00:00:00Z',
  data: { sessionId: 'S' },
}

describe('SessionStore', () => {
  it('saves under auth/<sourceId>.json with mode 0600 and loads back', async () => {
    const ctx = makeEngineContext({ sourceId: 'bank' })
    const st = new SessionStore(ctx)
    expect(await st.load()).toBeUndefined()
    await st.save(s)
    expect(await st.load()).toEqual(s)
    expect(st.path()).toBe(`${ctx.workDir}/auth/bank.json`)
    const mode = (await (await import('node:fs/promises')).stat(st.path())).mode & 0o777
    expect(mode).toBe(0o600)
  })

  it('classifies valid / expiring / expired / missing', () => {
    expect(sessionStatus(s, now()).state).toBe('valid')
    expect(sessionStatus({ ...s, validUntil: '2026-09-26T00:00:00Z' }, now()).state).toBe(
      'expiring',
    )
    expect(sessionStatus({ ...s, validUntil: '2026-09-01T00:00:00Z' }, now()).state).toBe('expired')
    expect(sessionStatus(undefined, now()).state).toBe('missing')
  })

  it('requireSession throws AuthRequiredError with instructions when expired', async () => {
    const st = new SessionStore(makeEngineContext())
    await st.save({ ...s, validUntil: '2026-09-01T00:00:00Z' })
    await expect(requireSession(st, now, 'run portara auth')).rejects.toMatchObject({
      name: 'AuthRequiredError',
      instructions: 'run portara auth',
    })
  })

  it('clear removes the saved session', async () => {
    const st = new SessionStore(makeEngineContext())
    await st.save(s)
    expect(await st.load()).toEqual(s)
    await st.clear()
    expect(await st.load()).toBeUndefined()
  })

  it('clear is a no-op when no session exists', async () => {
    const st = new SessionStore(makeEngineContext())
    await expect(st.clear()).resolves.toBeUndefined()
  })

  it('load throws AuthRequiredError naming the path and how to re-authorise', async () => {
    const st = new SessionStore(makeEngineContext())
    await writeRaw(st, 'not json')
    await expect(st.load()).rejects.toThrow(st.path())
    await expect(st.load()).rejects.toThrow(/corrupt session file/)
    // Exit 4 with instructions, not a bare exit 1: the fix is to re-authorise.
    const err: unknown = await st.load().catch((e: unknown) => e)
    expect(err).toBeInstanceOf(AuthRequiredError)
    expect((err as AuthRequiredError).instructions).toMatch(/portara auth/)
  })

  it('load rejects syntactically valid JSON that is the wrong shape (e.g. {})', async () => {
    const st = new SessionStore(makeEngineContext())
    await writeRaw(st, '{}')
    await expect(st.load()).rejects.toThrow(/corrupt session file/)
  })

  it('load rejects a validUntil that is not a parseable date', async () => {
    const st = new SessionStore(makeEngineContext())
    await writeRaw(st, JSON.stringify({ ...s, validUntil: 'not-a-date' }))
    await expect(st.load()).rejects.toThrow(/corrupt session file/)
  })

  it('sessionStatus never reports valid for an unparseable validUntil', () => {
    expect(sessionStatus({ ...s, validUntil: 'garbage' }, now()).state).toBe('expired')
  })
})
