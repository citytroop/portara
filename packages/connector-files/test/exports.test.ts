import { describe, expect, it } from 'vitest'

import * as mod from '../src/index.js'

/** The profile surface ADR-0003 (extended in M2) makes public. A rename here is a breaking change for every profile package. */
const PROFILE_SURFACE = [
  'flrEngine',
  'flrRecords',
  'xmlEngine',
  'xmlRecords',
  'pdfEngine',
  'pdfRecords',
  'createFileEngine',
  'genericPlan',
  'genericStreamPlan',
  'FileReader',
  'resolveFiles',
  'defaultFileDeps',
  'Watermark',
  'applyFields',
  'compileFieldMap',
  'fieldMapDefs',
  'fieldMapProperty',
  'isParseFailure',
  'tabularRecords',
  'csvRows',
  'xlsxRows',
  'jsonRecords',
  'detectFileConfig',
  'FileAccessError',
  'FileParseError',
  'RejectLimitError',
  'ConfigError',
  'csvEngine',
  'xlsxEngine',
  'jsonEngine',
  'decimalFromNumber',
  'negateDecimal',
  'parseDecimalText',
  'compilePattern',
  'parseDate',
  'excelSerialToIso',
]

describe('public exports', () => {
  it('keeps the profile surface', () => {
    for (const name of PROFILE_SURFACE) expect(name in mod, name).toBe(true)
  })
})
