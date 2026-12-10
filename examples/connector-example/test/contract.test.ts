import { sourceEngineContract } from '@portara-io/testkit'
import { describe, expect, it } from 'vitest'

import { bookshelfFetch, config, engineWith, now } from './helpers.js'

// The shared suite every source engine must pass: manifest, batch and row
// shape, unique and repeatable keys, a cursor on every batch, resume.
sourceEngineContract({ describe, it, expect }, () => ({
  module: engineWith(bookshelfFetch().fetch),
  config,
  expectedStreams: ['books'],
  context: { sourceId: 'bookshelf', now },
}))
