#!/usr/bin/env node
import { CommanderError } from 'commander'

import { EXIT } from './exit-codes.js'
import { buildProgram } from './program.js'

const json = process.argv.includes('--json')

buildProgram({ json })
  .parseAsync(process.argv)
  .catch((err: unknown) => {
    if (err instanceof CommanderError) {
      // --help / --version: commander already printed; exit 0.
      if (err.exitCode === 0) {
        process.exitCode = EXIT.OK
        return
      }
      // Bad arguments, unknown command/option, missing argument → usage error.
      if (json) {
        const report = {
          ok: false,
          errors: [{ path: '', message: err.message.trim(), keyword: 'usage' }],
        }
        process.stdout.write(JSON.stringify(report, null, 2) + '\n')
      }
      process.exitCode = EXIT.USAGE
      return
    }
    process.stderr.write(`portara: ${(err as Error).message}\n`)
    // An engine's consent/credential failure keeps its own exit code even when
    // it escapes a command's own handling (matched by name: any engine's).
    process.exitCode =
      (err as { name?: string }).name === 'AuthRequiredError' ? EXIT.AUTH : EXIT.ERROR
  })
