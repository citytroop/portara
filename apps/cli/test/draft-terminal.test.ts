import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'

import { AnswersFileError, draftInteractive } from '../src/commands/draft.js'

const CSV = 'Id;Date;Amount;Memo\n1;03/04/2026;12,50;ZQX-SENTINEL\n2;04/04/2026;3,00;coffee\n'

describe('draft on a terminal', () => {
  it('asks, loops until complete, previews five rows on the terminal only, writes the file', async () => {
    const d = mkdtempSync(join(tmpdir(), 'portara-draft-tty-'))
    const cwd = process.cwd()
    process.chdir(d)
    try {
      writeFileSync('jan.csv', CSV)
      const input = new PassThrough()
      const output = new PassThrough()
      let out = ''
      output.on('data', (c: Buffer) => (out += c.toString()))
      const p = draftInteractive('jan.csv', { out: 'p.yml' }, { input, output, isTty: true })
      // Each round opens its own reader and drops lines it did not ask for, so answer a round
      // only once its first prompt is on screen. Round 1 (the engine): "csv". The built-ins are
      // generic engines with no domain, so no "specific function" step comes first.
      const when = async (marker: string, lines: string[]): Promise<void> => {
        while (!out.includes(marker)) await new Promise((r) => setTimeout(r, 5))
        input.write(lines.map((l) => `${l}\n`).join(''))
      }
      void (async () => {
        await when('Which engine reads this source?', ['csv'])
        // round 2: pipeline name, source id, path, headerRow, key (all defaults), date pattern 2 = dd/MM/yyyy, decimal question 1
        await when('Pipeline name', ['', '', '', '', '', '2', '1'])
      })()
      const report = await p
      expect(report.status, out).toBe('complete')
      expect(out).toContain('Pipeline name')
      expect(out).not.toContain('specific function')
      expect(out).toContain('"decimalSeparator":","') // the decimal option is readable
      expect(out).not.toContain('[object Object]')
      expect(out).toContain('ZQX-SENTINEL') // the preview, on the user's own terminal
      expect(JSON.stringify(report)).not.toContain('ZQX-SENTINEL')
      expect(readFileSync('p.yml', 'utf8')).toContain('dd/MM/yyyy')
    } finally {
      process.chdir(cwd)
    }
  })
  it('an answers file that is not an object is refused before any question', async () => {
    const d = mkdtempSync(join(tmpdir(), 'portara-draft-tty-'))
    writeFileSync(join(d, 'a.json'), '["ZQX"]')
    const io = { input: new PassThrough(), output: new PassThrough(), isTty: true }
    await expect(
      draftInteractive(undefined, { answers: join(d, 'a.json') }, io),
    ).rejects.toBeInstanceOf(AnswersFileError)
  })
})
