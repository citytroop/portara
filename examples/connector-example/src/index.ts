// @portara-io/connector-example: a reference connector for the fictional
// Bookshelf API, shipped as a Portara plugin. A pipeline names this package
// under `plugins:` and then uses `type: bookshelf` as its source.
import type { RestEngineModule } from '@portara-io/connector-rest'
import type { PortaraPlugin, SourceEngineModule } from '@portara-io/core'

import { createRestEngine } from '@portara-io/connector-rest'
import { PLUGIN_API_VERSION } from '@portara-io/core'

import type { BookshelfConfig } from './config.js'

import { manifest } from './manifest.js'
import { bookshelfProfile } from './profile.js'

/** The `type: bookshelf` source engine: the Bookshelf profile on the generic REST engine. */
export const bookshelfEngine: RestEngineModule<BookshelfConfig> = createRestEngine(bookshelfProfile)

export { bookshelfProfile, mapBook } from './profile.js'
export { configSchema, manifest } from './manifest.js'
export { type BookshelfConfig, validateBookshelfConfig } from './config.js'

/** What the `portara` CLI loads. It reads this one named export and no other. */
export const portaraPlugin: PortaraPlugin = {
  apiVersion: PLUGIN_API_VERSION,
  name: '@portara-io/connector-example',
  version: manifest.version,
  sources: [bookshelfEngine] as SourceEngineModule<unknown>[],
}
