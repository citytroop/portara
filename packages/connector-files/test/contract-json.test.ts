import { sourceEngineContract } from '@portara-io/testkit'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { createFileEngine, jsonProfile } from '../src/engine.js'
import { defaultFileDeps } from '../src/files/resolve.js'

const d = mkdtempSync(join(tmpdir(), 'portara-contract-json-'))
writeFileSync(join(d, 'a.ndjson'), '{"id":1,"v":"x"}\n{"id":1,"v":"x"}\n{"id":2,"v":"y"}\n')
writeFileSync(join(d, 'b.ndjson'), '{"id":3,"v":"z"}\n')

sourceEngineContract({ describe, it, expect }, () => ({
  module: createFileEngine(jsonProfile(), { ...defaultFileDeps(), cwd: () => d }),
  config: { path: '*.ndjson', options: { lines: true }, batchSize: 2, stream: 'rows' },
  expectedStreams: ['rows'],
}))
