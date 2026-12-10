import { EXIT } from '../exit-codes.js'
import { emit, setExit } from '../output.js'
import { registryFromFlags } from '../plugins/scan.js'

export interface ConnectorsListOptions {
  json?: boolean
  /** Plugin packages to load on top of the built-ins (repeatable `--plugin`). */
  plugin?: string[]
  /** Load every plugin the marker scan finds. */
  allPlugins?: boolean
}

/**
 * `portara connectors list` — the manifests agents and humans configure engines
 * from, each with its `origin`: 'builtin' or the plugin package that registered it.
 */
export async function connectorsListCommand(opts: ConnectorsListOptions): Promise<void> {
  const json = opts.json ?? false
  const loaded = await registryFromFlags(opts, process.cwd())
  if (!loaded.ok) {
    emit(json, { ok: false, errors: loaded.errors }, () =>
      loaded.errors.map((e) => `✖ ${e.message}`).join('\n'),
    )
    setExit(EXIT.INVALID)
    return
  }
  const { registry } = loaded
  const manifests = [...registry.connectors, ...registry.destinations].map((c) => ({
    ...c.manifest,
    origin: registry.originOf(c.manifest.kind, c.manifest.id) ?? 'builtin',
  }))
  emit(json, manifests, () => {
    if (manifests.length === 0) return '(no connectors registered)'
    // Minimum widths keep the built-in-only table as it always was.
    const width = (min: number, values: string[]): number =>
      Math.max(min, ...values.map((v) => v.length))
    const w = {
      id: width(
        18,
        manifests.map((m) => m.id),
      ),
      kind: width(
        12,
        manifests.map((m) => m.kind),
      ),
      version: width(
        8,
        manifests.map((m) => m.version),
      ),
      origin: width(
        24,
        manifests.map((m) => m.origin),
      ),
    }
    const line = (
      id: string,
      kind: string,
      version: string,
      origin: string,
      name: string,
    ): string =>
      `${id.padEnd(w.id)} ${kind.padEnd(w.kind)} ${version.padEnd(w.version)} ${origin.padEnd(w.origin)} ${name}`
    return [
      line('ID', 'KIND', 'VERSION', 'ORIGIN', 'NAME'),
      ...manifests.map((m) => line(m.id, m.kind, m.version, m.origin, m.displayName)),
    ].join('\n')
  })
  setExit(EXIT.OK)
}
