import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { portara } from './helpers.js'

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'portara-detect-cli-'))
}

describe('portara detect', () => {
  it('proposes a source block as JSON', async () => {
    const d = tmp()
    writeFileSync(join(d, 'a.csv'), 'id;amount\n1;1.50\n2;2.25\n')
    const r = await portara(['detect', 'a.csv', '--json'], {}, d)
    expect(r.code, r.stdout + r.stderr).toBe(0)
    const report = JSON.parse(r.stdout) as {
      ok: boolean
      type: string
      config: { options: { delimiter: string } }
    }
    expect(report.ok).toBe(true)
    expect(report.type).toBe('csv')
    expect(report.config.options.delimiter).toBe(';')
  })
  it('prints a pasteable YAML block and the findings', async () => {
    const d = tmp()
    writeFileSync(join(d, 'a.csv'), 'id;amount\n1;1.50\n2;2.25\n')
    const r = await portara(['detect', 'a.csv'], {}, d)
    expect(r.code).toBe(0)
    expect(r.stdout).toContain('source:')
    expect(r.stdout).toContain('findings:')
    expect(r.stdout).not.toContain('1.50')
  })
  it('a missing file exits 2; a forced wrong type exits 1', async () => {
    const d = tmp()
    expect((await portara(['detect', 'nope.csv', '--json'], {}, d)).code).toBe(2)
    writeFileSync(join(d, 'a.csv'), 'id\n1\n')
    const r = await portara(['detect', 'a.csv', '--type', 'xlsx', '--json'], {}, d)
    expect(r.code).toBe(1)
    expect(r.stdout).toContain('not an .xlsx zip')
  })

  it('detects the M2.5 formats and accepts them in --type', async () => {
    const d = tmp()
    writeFileSync(join(d, 'a.xml'), '<Rows><Row><Id>1</Id></Row><Row><Id>2</Id></Row></Rows>')
    const xml = await portara(['detect', 'a.xml', '--json'], {}, d)
    expect(xml.code, xml.stdout + xml.stderr).toBe(0)
    expect((JSON.parse(xml.stdout) as { type: string }).type).toBe('xml')
    writeFileSync(join(d, 'a.dat'), '0001 Ada  \n0002 Bob  \n')
    const flr = await portara(['detect', 'a.dat', '--type', 'flr', '--json'], {}, d)
    expect(flr.code, flr.stdout + flr.stderr).toBe(0)
    expect((JSON.parse(flr.stdout) as { type: string }).type).toBe('flr')
    expect(flr.stdout).not.toContain('Ada')
  })
})
