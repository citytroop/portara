import { sourceEngineContract } from '@portara-io/testkit'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { createFileEngine, csvProfile } from '../src/engine.js'
import { defaultFileDeps } from '../src/files/resolve.js'

const d = mkdtempSync(join(tmpdir(), 'portara-contract-csv-'))
// Two files, small batches, and exact repeats: proves per-file occurrence keys,
// mid-file watermarks and the resume subset/superset rule.
writeFileSync(join(d, 'a.csv'), 'id,v\n1,x\n1,x\n2,y\n')
writeFileSync(join(d, 'b.csv'), 'id,v\n3,z\n')

sourceEngineContract({ describe, it, expect }, () => ({
  module: createFileEngine(csvProfile(), { ...defaultFileDeps(), cwd: () => d }),
  config: { path: '*.csv', batchSize: 2, stream: 'rows' },
  expectedStreams: ['rows'],
}))
