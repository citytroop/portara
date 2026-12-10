import type { DestinationEngineModule, SourceEngineModule } from '@portara-io/core'

import {
  csvDestination,
  csvEngine,
  flrEngine,
  jsonDestination,
  jsonEngine,
  ndjsonDestination,
  pdfEngine,
  xlsxEngine,
  xmlEngine,
} from '@portara-io/connector-files'
import { restEngine } from '@portara-io/connector-rest'
import {
  mysqlEngine,
  mysqlSourceEngine,
  postgresEngine,
  postgresSourceEngine,
} from '@portara-io/connector-sql'

/**
 * Built-in source engines: the generic engines only. Domain engines (profiles
 * for one provider) ship as plugins: a pipeline names their package under
 * `plugins:` and `loadPlugins` (`src/plugins/load.ts`) adds their engines on top
 * of these to build the registry a command uses.
 */
export const connectors: SourceEngineModule<unknown>[] = [
  restEngine as SourceEngineModule<unknown>,
  csvEngine as SourceEngineModule<unknown>,
  xlsxEngine as SourceEngineModule<unknown>,
  jsonEngine as SourceEngineModule<unknown>,
  flrEngine as SourceEngineModule<unknown>,
  xmlEngine as SourceEngineModule<unknown>,
  pdfEngine as SourceEngineModule<unknown>,
  postgresSourceEngine as SourceEngineModule<unknown>,
  mysqlSourceEngine as SourceEngineModule<unknown>,
]

/** Built-in destination engines the `target:` block can name. Plugins add to these through `loadPlugins`. */
export const destinations: DestinationEngineModule<unknown>[] = [
  postgresEngine,
  mysqlEngine,
  ndjsonDestination,
  csvDestination,
  jsonDestination,
] as DestinationEngineModule<unknown>[]
