import type { ValidationIssue } from '@portara-io/core'

import { relative } from 'node:path'

import { EXIT } from '../exit-codes.js'
import { emit, setExit } from '../output.js'
import { loadPlugins } from '../plugins/load.js'
import { pluginSpec, scanPlugins } from '../plugins/scan.js'

export interface PluginsListOptions {
  check?: boolean
  json?: boolean
}

/** One row of `plugins list`; the last four fields appear only with `--check`. */
export interface PluginRow {
  name: string
  version: string
  /** The package directory, relative to the current directory. */
  path: string
  status?: 'ok' | 'error'
  sources?: string[]
  destinations?: string[]
  errors?: ValidationIssue[]
}

/**
 * `portara plugins list` — the installed plugins, found by the `package.json`
 * marker without running any of their code. With `--check` each is loaded on
 * its own, so one failure does not hide another; exit 1 when any fails.
 */
export async function pluginsListCommand(opts: PluginsListOptions): Promise<void> {
  const cwd = process.cwd()
  const found = await scanPlugins(cwd)
  const rows: PluginRow[] = []
  for (const p of found) {
    const row: PluginRow = { name: p.name, version: p.version, path: relative(cwd, p.dir) }
    if (opts.check === true) {
      const loaded = await loadPlugins([pluginSpec(p.dir, cwd)], cwd, { pathPrefix: '', cwd })
      if (loaded.ok) {
        const plugin = loaded.registry.plugins[0]
        row.status = 'ok'
        row.sources = plugin?.sources ?? []
        row.destinations = plugin?.destinations ?? []
      } else {
        row.status = 'error'
        row.errors = loaded.errors
      }
    }
    rows.push(row)
  }
  emit(opts.json ?? false, rows, () => formatRows(rows, opts.check === true))
  setExit(rows.some((r) => r.status === 'error') ? EXIT.ERROR : EXIT.OK)
}

function formatRows(rows: PluginRow[], check: boolean): string {
  if (rows.length === 0) return '(no plugins installed)'
  const nameWidth = Math.max(4, ...rows.map((r) => r.name.length))
  const versionWidth = Math.max(7, ...rows.map((r) => r.version.length))
  const pathWidth = Math.max(4, ...rows.map((r) => r.path.length))
  const line = (name: string, version: string, path: string, rest: string): string =>
    `${name.padEnd(nameWidth)}  ${version.padEnd(versionWidth)}  ${check ? `${path.padEnd(pathWidth)}  ${rest}` : path}`.trimEnd()
  const lines = [line('NAME', 'VERSION', 'PATH', 'STATUS  ENGINES')]
  for (const r of rows) {
    const engines = [
      ...(r.sources ?? []).map((id) => `source:${id}`),
      ...(r.destinations ?? []).map((id) => `destination:${id}`),
    ].join(', ')
    lines.push(line(r.name, r.version, r.path, `${(r.status ?? '').padEnd(6)}  ${engines}`))
    for (const e of r.errors ?? []) lines.push(`  ✖ ${e.message}`)
  }
  return lines.join('\n')
}
