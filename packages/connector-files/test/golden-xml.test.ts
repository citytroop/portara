import { expectGolden } from '@portara-io/testkit'
import { describe, it } from 'vitest'

import { xmlProfile } from '../src/engine.js'
import { xmlCases } from './fixtures/xml.js'
import { goldenRun } from './helpers/run.js'

describe('xml golden', () => {
  for (const c of xmlCases) {
    it(c.name, async () => {
      const actual = await goldenRun(
        xmlProfile(),
        { 'f.xml': c.file },
        { path: 'f.xml', ...c.config },
        'xml-golden',
      )
      await expectGolden(actual, `test/golden/xml-${c.name}.json`)
    })
  }
})
