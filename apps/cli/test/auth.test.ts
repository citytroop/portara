import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { fixtures, portara } from './helpers.js'

const SECRET = 'secret-that-must-never-be-printed'
const DAY_MS = 86_400_000
const EXPIRED = join(fixtures, 'fixture-auth-expired.yml')
const STATES = join(fixtures, 'auth-states.yml')

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'portara-auth-'))
}

/**
 * The session file `fixture-auth-expired.yml` (source id `fx-auth`) reads: its
 * `validUntil` decides the state. A field the engine does not report must
 * never reach the output.
 */
function seedSession(workDir: string, validForDays: number): void {
  mkdirSync(join(workDir, 'auth'), { recursive: true })
  writeFileSync(
    join(workDir, 'auth', 'fx-auth.json'),
    JSON.stringify({
      validUntil: new Date(Date.now() + validForDays * DAY_MS).toISOString(),
      secret: SECRET,
    }),
  )
}

/** The status `auth-states.yml` (source id `states`) reports, verbatim. */
function seedStatus(workDir: string, status: Record<string, unknown>): void {
  mkdirSync(join(workDir, 'auth'), { recursive: true })
  writeFileSync(join(workDir, 'auth', 'states.json'), JSON.stringify(status))
}

describe('portara auth status', () => {
  it('exits 4 with state missing when no session has been stored', async () => {
    const dir = tmp()
    const r = await portara([
      'auth',
      'status',
      EXPIRED,
      '--work-dir',
      join(dir, '.portara'),
      '--json',
    ])
    expect(r.code, r.stdout + r.stderr).toBe(4)
    expect(JSON.parse(r.stdout)).toMatchObject({
      ok: false,
      sourceId: 'fx-auth',
      type: 'fixture-auth',
      state: 'missing',
    })
  })

  it('reports the engine instructions, and prints the → line in human output too', async () => {
    const workDir = join(tmp(), '.portara')
    seedStatus(workDir, { state: 'expired', instructions: 'Run: portara auth <pipeline.yml>' })
    const json = await portara(['auth', 'status', STATES, '--work-dir', workDir, '--json'])
    expect(json.code, json.stdout + json.stderr).toBe(4)
    expect(JSON.parse(json.stdout).instructions).toMatch(/portara auth/)
    const human = await portara(['auth', 'status', STATES, '--work-dir', workDir])
    expect(human.code).toBe(4)
    expect(human.stdout).toContain('→ Run: portara auth')
  })

  it('exits 0 for a valid session and never prints what the engine does not report', async () => {
    const dir = tmp()
    const workDir = join(dir, '.portara')
    seedSession(workDir, 60)
    const r = await portara(['auth', 'status', EXPIRED, '--work-dir', workDir, '--json'])
    expect(r.code, r.stdout + r.stderr).toBe(0)
    expect(JSON.parse(r.stdout)).toMatchObject({ ok: true, state: 'valid' })
    expect(r.stdout).not.toContain(SECRET)
    expect(r.stderr).not.toContain(SECRET)
  })

  it('exits 0 with state expiring inside the renewal window, with the engine detail', async () => {
    const workDir = join(tmp(), '.portara')
    const validUntil = new Date(Date.now() + 3 * DAY_MS).toISOString()
    seedStatus(workDir, { state: 'expiring', validUntil, detail: { accounts: 2 } })
    const r = await portara(['auth', 'status', STATES, '--work-dir', workDir, '--json'])
    expect(r.code, r.stdout + r.stderr).toBe(0)
    expect(JSON.parse(r.stdout)).toMatchObject({
      ok: true,
      state: 'expiring',
      validUntil,
      detail: { accounts: 2 },
    })
  })

  it('exits 4 when the session has expired', async () => {
    const dir = tmp()
    const workDir = join(dir, '.portara')
    seedSession(workDir, -1)
    const r = await portara(['auth', 'status', EXPIRED, '--work-dir', workDir, '--json'])
    expect(r.code, r.stdout + r.stderr).toBe(4)
    expect(JSON.parse(r.stdout)).toMatchObject({ ok: false, state: 'expired' })
  })
})

describe('portara auth (login is the default subcommand)', () => {
  it('exits 2 when the connector has no interactive auth', async () => {
    const dir = tmp()
    const r = await portara([
      'auth',
      join(fixtures, 'rest-local.yml'),
      '--work-dir',
      join(dir, '.portara'),
      '--json',
    ])
    expect(r.code).toBe(2)
    const report = JSON.parse(r.stdout)
    expect(report.ok).toBe(false)
    expect(report.errors[0].message).toBe(
      'connector "rest" has no interactive auth; configure auth: in the YAML',
    )
  })

  it('exits 2 for the same pipeline under `auth status`', async () => {
    const dir = tmp()
    const r = await portara([
      'auth',
      'status',
      join(fixtures, 'rest-local.yml'),
      '--work-dir',
      join(dir, '.portara'),
      '--json',
    ])
    expect(r.code).toBe(2)
  })

  it('exits 3 for an invalid connector config', async () => {
    const r = await portara(['auth', 'status', join(fixtures, 'rest-bad-auth.yml'), '--json'])
    expect(r.code).toBe(3)
    expect(JSON.parse(r.stdout).errors.map((e: { path: string }) => e.path)).toEqual(
      expect.arrayContaining(['/source/auth/strategy']),
    )
  })

  it('exits 2 when the pipeline file cannot be read', async () => {
    const dir = tmp()
    const r = await portara(['auth', 'status', join(dir, 'nope.yml'), '--json'])
    expect(r.code).toBe(2)
    expect(JSON.parse(r.stdout).errors[0].keyword).toBe('io')
  })

  it('exits 2 for a non-numeric --port', async () => {
    const dir = tmp()
    const r = await portara([
      'auth',
      EXPIRED,
      '--port',
      'soon',
      '--work-dir',
      join(dir, '.portara'),
      '--json',
    ])
    expect(r.code).toBe(2)
    expect(JSON.parse(r.stdout).errors[0].keyword).toBe('usage')
  })
})
