import { expectGolden } from '@portara-io/testkit'
import { describe, it } from 'vitest'

import { pdfProfile } from '../src/engine.js'
import { pdfCases } from './fixtures/pdf.js'
import { goldenRun } from './helpers/run.js'

describe('pdf golden', () => {
  for (const c of pdfCases) {
    it(c.name, async () => {
      const actual = await goldenRun(
        pdfProfile(),
        { 'f.pdf': c.file },
        { path: 'f.pdf', ...c.config },
        'pdf-golden',
      )
      await expectGolden(actual, `test/golden/pdf-${c.name}.json`)
    })
  }
})
