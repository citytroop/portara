import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))

/** The built binary under test: CLI tests exercise the real `portara`, so `pnpm build` first. */
export const bin = join(here, '..', 'dist', 'bin.js')
export const fixtures = join(here, 'fixtures')
export const examples = join(here, '..', '..', '..', 'examples')

export interface PortaraResult {
  code: number | null
  stdout: string
  stderr: string
}

/**
 * Run the binary with a minimal environment, so a stray `${env.*}` in a fixture
 * fails loudly. Asynchronous on purpose: a test may serve the fixture API from
 * its own process, and a synchronous spawn would block the event loop that
 * server runs on.
 */
export function portara(
  args: string[],
  env: Record<string, string> = {},
  cwd?: string,
): Promise<PortaraResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, ...args], {
      env: { PATH: process.env['PATH'] ?? '', ...env },
      ...(cwd === undefined ? {} : { cwd }),
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => (stdout += chunk))
    child.stderr.on('data', (chunk: string) => (stderr += chunk))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}
