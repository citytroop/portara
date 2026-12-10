import { canonicalize, canonicalJson } from '@portara-io/core'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export class GoldenMismatchError extends Error {
  constructor(
    public readonly goldenPath: string,
    detail: string,
  ) {
    super(`Golden file mismatch: ${goldenPath}\n${detail}\nRun with UPDATE_GOLDEN=1 to refresh.`)
    this.name = 'GoldenMismatchError'
  }
}

/** Raised in CI when a golden file is missing: a renamed or mistyped path must not pass silently. */
export class GoldenMissingError extends Error {
  constructor(public readonly goldenPath: string) {
    super(
      `Golden file missing: ${goldenPath}\nCommit it (run locally, or with UPDATE_GOLDEN=1) — a missing golden is not created in CI.`,
    )
    this.name = 'GoldenMissingError'
  }
}

export interface GoldenOptions {
  /** Rewrite the golden file. Defaults to `process.env.UPDATE_GOLDEN === '1'`. */
  update?: boolean
  /** In CI a missing golden fails instead of being created. Defaults to `process.env.CI` being set. */
  ci?: boolean
}

function ciDefault(): boolean {
  const ci = process.env['CI']
  return ci !== undefined && ci !== '' && ci !== '0' && ci.toLowerCase() !== 'false'
}

/**
 * Compare `actual` (canonicalized) with the JSON stored at `goldenPath`.
 * A missing golden file is written on first local run; `UPDATE_GOLDEN=1` rewrites it;
 * in CI a missing file is an error.
 */
export async function expectGolden(
  actual: unknown,
  goldenPath: string,
  opts: GoldenOptions = {},
): Promise<void> {
  const update = opts.update ?? process.env['UPDATE_GOLDEN'] === '1'
  const ci = opts.ci ?? ciDefault()
  const pretty = JSON.stringify(canonicalize(actual), null, 2) + '\n'
  let existing: string | undefined
  try {
    existing = await readFile(goldenPath, 'utf8')
  } catch {
    existing = undefined
  }
  if (existing === undefined && ci && !update) throw new GoldenMissingError(goldenPath)
  if (existing === undefined || update) {
    await mkdir(dirname(goldenPath), { recursive: true })
    await writeFile(goldenPath, pretty, 'utf8')
    return
  }
  if (canonicalJson(JSON.parse(existing)) === canonicalJson(actual)) return
  throw new GoldenMismatchError(goldenPath, firstDifference(existing, pretty))
}

function firstDifference(expected: string, actual: string): string {
  const e = expected.split('\n')
  const a = actual.split('\n')
  for (let i = 0; i < Math.max(e.length, a.length); i++) {
    if (e[i] !== a[i]) return `line ${i + 1}:\n- ${e[i] ?? '<eof>'}\n+ ${a[i] ?? '<eof>'}`
  }
  return 'content differs only in formatting'
}
