import {
  type DestinationEngineModule,
  isPortaraPlugin,
  PLUGIN_API_VERSION,
  type SourceEngineModule,
  validateManifest,
  type ValidationIssue,
} from '@portara-io/core'
import { realpath } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

import {
  connectors as builtinConnectors,
  destinations as builtinDestinations,
} from '../registry.js'
import { resolvePlugin } from './resolve.js'

/** A plugin that loaded, as `validate` and `connectors list` report it. */
export interface LoadedPlugin {
  /**
   * How the plugin is named in a recipe: the spec as given in `plugins:` or
   * `--plugin`; for one found by `--all-plugins`, its package name.
   */
  spec: string
  name: string
  version: string
  sources: string[]
  destinations: string[]
}

/** The engines one command can drive: the built-ins plus the pipeline's plugins. */
export interface Registry {
  connectors: SourceEngineModule<unknown>[]
  destinations: DestinationEngineModule<unknown>[]
  /**
   * 'builtin' or the name of the plugin that registered the engine, or `undefined`
   * when none is registered. Source and destination ids are separate namespaces.
   */
  originOf(kind: EngineKind, id: string): string | undefined
  plugins: LoadedPlugin[]
  findConnector(type: string): SourceEngineModule<unknown> | undefined
  findDestination(type: string): DestinationEngineModule<unknown> | undefined
}

export type LoadPluginsResult =
  { ok: true; registry: Registry } | { ok: false; errors: ValidationIssue[] }

export type EngineKind = 'source' | 'destination'

const BUILTIN = 'builtin'

/** The key of an engine in the origin map: ids are unique per kind, not across kinds. */
const originKey = (kind: EngineKind, id: string): string => `${kind}:${id}`

/** A fresh registry of the built-in engines only. */
export function builtinRegistry(): Registry {
  return createRegistry().registry
}

/** A fresh built-in registry and its origin map, which the loader extends. */
function createRegistry(): { registry: Registry; origins: Map<string, string> } {
  const connectors = [...builtinConnectors]
  const destinations = [...builtinDestinations]
  const origins = new Map<string, string>()
  for (const c of connectors) origins.set(originKey('source', c.manifest.id), BUILTIN)
  for (const d of destinations) origins.set(originKey('destination', d.manifest.id), BUILTIN)
  const registry: Registry = {
    connectors,
    destinations,
    plugins: [],
    originOf: (kind, id) => origins.get(originKey(kind, id)),
    findConnector: (type) => connectors.find((c) => c.manifest.id === type),
    findDestination: (type) => destinations.find((d) => d.manifest.id === type),
  }
  return { registry, origins }
}

interface Engine {
  kind: EngineKind
  id: string
  module: SourceEngineModule<unknown> | DestinationEngineModule<unknown>
}

/**
 * Load the plugins a pipeline names (`plugins:`) or the `--plugin` flag gives,
 * on top of the built-in registry. Every spec is processed, so every problem is
 * reported at once; a plugin with any problem contributes no engines. An engine
 * id already registered for the same kind (built-in or by an earlier plugin) is
 * an error: plugins never override. A source and a destination may share an id.
 *
 * Issues have `path: '<pathPrefix>/<index>'` (default prefix `/plugins`); with
 * `pathPrefix: ''` every path is `''` (the flag has no position in a document).
 */
export async function loadPlugins(
  specs: string[],
  baseDir: string,
  opts: { pathPrefix?: string; cwd?: string } = {},
): Promise<LoadPluginsResult> {
  const prefix = opts.pathPrefix ?? '/plugins'
  const { registry, origins } = createRegistry()
  /** Origin key -> the spec that registered it, for duplicate messages. */
  const originSpec = new Map<string, string>()
  /** Real package directory -> the first spec that named it. */
  const seenPackages = new Map<string, string>()
  const errors: ValidationIssue[] = []

  for (const [index, spec] of specs.entries()) {
    const path = prefix === '' ? '' : `${prefix}/${index}`
    const fail = (message: string): void => {
      errors.push({ path, keyword: 'plugin', message })
    }

    const resolved = await resolvePlugin(spec, baseDir, opts.cwd)
    if (!resolved.ok) {
      fail(resolved.message)
      continue
    }
    const { dir, entry } = resolved.value

    const identity = await realpath(dir).catch(() => dir)
    const firstSpec = seenPackages.get(identity)
    if (firstSpec !== undefined) {
      fail(`plugin "${spec}" is the same package as plugin "${firstSpec}"; list it once`)
      continue
    }
    seenPackages.set(identity, spec)

    let mod: Record<string, unknown>
    try {
      mod = (await import(pathToFileURL(entry).href)) as Record<string, unknown>
    } catch (err) {
      fail(
        `plugin "${spec}" failed to load (${entry}): ${err instanceof Error ? err.message : String(err)}`,
      )
      continue
    }

    const plugin = mod['portaraPlugin']
    if (plugin === undefined) {
      fail(`plugin "${spec}" does not export portaraPlugin (${entry})`)
      continue
    }
    if (!isPortaraPlugin(plugin)) {
      const apiVersion =
        typeof plugin === 'object' && plugin !== null
          ? (plugin as Record<string, unknown>)['apiVersion']
          : undefined
      fail(
        apiVersion !== undefined && apiVersion !== PLUGIN_API_VERSION
          ? `plugin "${spec}" has apiVersion ${JSON.stringify(apiVersion)}, this tool supports ${PLUGIN_API_VERSION}; upgrade the plugin or the tool`
          : `plugin "${spec}": portaraPlugin is malformed (needs apiVersion ${PLUGIN_API_VERSION}, a name, a version, and optional sources/destinations arrays)`,
      )
      continue
    }

    const engines: Engine[] = []
    const problems: string[] = []
    const takenHere = new Set<string>()
    const lists: [EngineKind, 'sources' | 'destinations', unknown[]][] = [
      ['source', 'sources', plugin.sources ?? []],
      ['destination', 'destinations', plugin.destinations ?? []],
    ]
    for (const [kind, listName, list] of lists) {
      for (const [i, element] of list.entries()) {
        const at = `${listName}[${i}]`
        if (!isEngineModule(element)) {
          problems.push(`${at} is not an engine module (needs a manifest and a create function)`)
          continue
        }
        const checked = validateManifest(element.manifest)
        if (!checked.ok) {
          const id = (element.manifest as Record<string, unknown>)['id']
          const named = typeof id === 'string' ? ` "${id}"` : ''
          const why = checked.errors.map((e) => `${e.path || '/'} ${e.message}`).join('; ')
          problems.push(`${at}${named} has an invalid manifest: ${why}`)
          continue
        }
        const { id } = checked.value
        if (checked.value.kind !== kind) {
          problems.push(
            `${at} "${id}" has kind "${checked.value.kind}", but ${listName} holds kind "${kind}"`,
          )
          continue
        }
        const key = originKey(kind, id)
        const holder = origins.get(key)
        if (holder !== undefined) {
          const by =
            holder === BUILTIN
              ? 'builtin'
              : `plugin "${holder}" ("${originSpec.get(key) ?? holder}")`
          problems.push(
            `${kind} "${id}" is already registered by ${by}; plugins never override an engine`,
          )
          continue
        }
        if (takenHere.has(key)) {
          problems.push(`${kind} "${id}" is registered twice by this plugin`)
          continue
        }
        takenHere.add(key)
        engines.push({ kind, id, module: element as Engine['module'] })
      }
    }
    if (problems.length > 0) {
      for (const p of problems) fail(`plugin "${spec}": ${p}`)
      continue
    }

    for (const e of engines) {
      if (e.kind === 'source') registry.connectors.push(e.module as SourceEngineModule<unknown>)
      else registry.destinations.push(e.module as DestinationEngineModule<unknown>)
      origins.set(originKey(e.kind, e.id), plugin.name)
      originSpec.set(originKey(e.kind, e.id), spec)
    }
    registry.plugins.push({
      spec,
      name: plugin.name,
      version: plugin.version,
      sources: engines.filter((e) => e.kind === 'source').map((e) => e.id),
      destinations: engines.filter((e) => e.kind === 'destination').map((e) => e.id),
    })
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, registry }
}

function isEngineModule(value: unknown): value is { manifest: unknown; create: unknown } {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  return (
    typeof v['manifest'] === 'object' && v['manifest'] !== null && typeof v['create'] === 'function'
  )
}
