import { expectGolden } from '@portara-io/testkit'
import { describe, it } from 'vitest'

import { flrProfile } from '../src/engine.js'
import { flrCases } from './fixtures/flr.js'
import { goldenRun } from './helpers/run.js'

describe('flr golden', () => {
  for (const c of flrCases) {
    it(c.name, async () => {
      const actual = await goldenRun(
        flrProfile(),
        { 'f.txt': c.file },
        { path: 'f.txt', ...c.config },
        'flr-golden',
      )
      await expectGolden(actual, `test/golden/flr-${c.name}.json`)
    })
  }
})
