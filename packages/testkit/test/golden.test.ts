import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { expectGolden, GoldenMismatchError, GoldenMissingError } from '../src/index.js'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'portara-golden-'))
})

/** The tests below state `ci` themselves; CI= in the ambient environment must not decide. */
const setCi = (value: string | undefined): void => {
  if (value === undefined) delete process.env['CI']
  else process.env['CI'] = value
}
const ambientCi = process.env['CI']
afterEach(() => {
  setCi(ambientCi)
})

describe('expectGolden', () => {
  it('writes the golden file when it does not exist yet', async () => {
    const path = join(dir, 'a.golden.json')
    // ci: false is the local first run this test is about. Left to the default it would
    // read CI= from the environment and assert the opposite behaviour under CI.
    await expectGolden({ b: 1, a: [1, 2] }, path, { ci: false })
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ a: [1, 2], b: 1 })
  })

  it('refuses to create a missing golden file in CI (a typo must not pass silently)', async () => {
    const path = join(dir, 'missing.golden.json')
    await expect(expectGolden({ a: 1 }, path, { ci: true })).rejects.toThrow(GoldenMissingError)
    await expect(expectGolden({ a: 1 }, path, { ci: true })).rejects.toThrow(/UPDATE_GOLDEN=1/)
  })

  it('still writes a missing golden in CI when update is requested', async () => {
    const path = join(dir, 'missing2.golden.json')
    await expectGolden({ a: 1 }, path, { ci: true, update: true })
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ a: 1 })
  })

  it('passes when the canonical content matches regardless of key order', async () => {
    const path = join(dir, 'b.golden.json')
    await writeFile(path, JSON.stringify({ a: 1, b: 2 }, null, 2))
    await expect(expectGolden({ b: 2, a: 1 }, path)).resolves.toBeUndefined()
  })

  it('throws GoldenMismatchError with a diff hint when the content differs', async () => {
    const path = join(dir, 'c.golden.json')
    await writeFile(path, JSON.stringify({ a: 1 }))
    await expect(expectGolden({ a: 2 }, path)).rejects.toThrow(GoldenMismatchError)
    await expect(expectGolden({ a: 2 }, path)).rejects.toThrow(/UPDATE_GOLDEN=1/)
  })

  it('rewrites the golden file when UPDATE_GOLDEN=1', async () => {
    const path = join(dir, 'd.golden.json')
    await writeFile(path, JSON.stringify({ a: 1 }))
    await expectGolden({ a: 2 }, path, { update: true })
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ a: 2 })
  })
})

describe('the CI default', () => {
  it('refuses a missing golden when CI is set and the caller says nothing', async () => {
    setCi('true')
    const path = join(dir, 'env-ci.golden.json')
    await expect(expectGolden({ a: 1 }, path)).rejects.toThrow(GoldenMissingError)
  })

  it('writes a missing golden when CI is absent', async () => {
    setCi(undefined)
    const path = join(dir, 'env-local.golden.json')
    await expectGolden({ a: 1 }, path)
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ a: 1 })
  })

  it.each(['', '0', 'false', 'FALSE'])('treats CI=%j as not CI', async (value) => {
    setCi(value)
    const path = join(dir, 'env-falsey.golden.json')
    await expectGolden({ a: 1 }, path)
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ a: 1 })
  })

  it('lets an explicit ci option override the environment', async () => {
    setCi('true')
    const path = join(dir, 'env-override.golden.json')
    await expectGolden({ a: 1 }, path, { ci: false })
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ a: 1 })
  })
})
