import { describe, expect, it } from 'vitest'

import { formatReport, type AuthReport } from '../src/commands/auth.js'

describe('auth formatReport', () => {
  it('appends the → instructions line on the errors branch (engine-error path), mirroring extract', () => {
    const report: AuthReport = {
      ok: false,
      sourceId: 'fx-auth',
      type: 'fixture-auth',
      errors: [{ path: '', message: 'session is expired', keyword: 'auth' }],
      instructions: 'Run: portara auth <pipeline.yml>',
    }
    const text = formatReport('pipeline.yml', report)
    expect(text).toContain('session is expired')
    expect(text).toContain('→ Run: portara auth <pipeline.yml>')
  })

  it('omits the → line when the engine gave no instructions', () => {
    const report: AuthReport = {
      ok: false,
      errors: [{ path: '', message: 'boom', keyword: 'error' }],
    }
    expect(formatReport('pipeline.yml', report)).not.toContain('→')
  })
})
