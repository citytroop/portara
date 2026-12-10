import type { DestinationEngineModule } from './destination.js'
import type { SourceEngineModule } from './engine.js'

/** The plugin contract version this build of `@portara-io/core` understands. */
export const PLUGIN_API_VERSION = 1

/**
 * What a connector plugin package exports as the named export `portaraPlugin`
 * (the loader reads no other export): the engines it adds to the registry. Manifests are validated by the loader, not here.
 */
export interface PortaraPlugin {
  apiVersion: 1
  name: string
  version: string
  sources?: SourceEngineModule<unknown>[]
  destinations?: DestinationEngineModule<unknown>[]
}

/** Shape check only: the version, the identity strings and the engine arrays. */
export function isPortaraPlugin(value: unknown): value is PortaraPlugin {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  if (v.apiVersion !== PLUGIN_API_VERSION) return false
  if (typeof v.name !== 'string' || v.name === '') return false
  if (typeof v.version !== 'string' || v.version === '') return false
  if (v.sources !== undefined && !Array.isArray(v.sources)) return false
  if (v.destinations !== undefined && !Array.isArray(v.destinations)) return false
  return true
}
