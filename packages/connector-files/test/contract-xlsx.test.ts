import { buildXlsx, sourceEngineContract } from '@portara-io/testkit'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { createFileEngine, xlsxProfile } from '../src/engine.js'
import { defaultFileDeps } from '../src/files/resolve.js'

const d = mkdtempSync(join(tmpdir(), 'portara-contract-xlsx-'))
writeFileSync(
  join(d, 'a.xlsx'),
  buildXlsx({
    sheets: [
      {
        name: 'S',
        rows: [
          ['id', 'v'],
          [1, 'x'],
          [1, 'x'],
          [2, 'y'],
        ],
      },
    ],
  }),
)
writeFileSync(
  join(d, 'b.xlsx'),
  buildXlsx({
    sheets: [
      {
        name: 'S',
        rows: [
          ['id', 'v'],
          [3, 'z'],
        ],
      },
    ],
  }),
)

sourceEngineContract({ describe, it, expect }, () => ({
  module: createFileEngine(xlsxProfile(), { ...defaultFileDeps(), cwd: () => d }),
  config: { path: '*.xlsx', batchSize: 2, stream: 'rows' },
  expectedStreams: ['rows'],
}))
