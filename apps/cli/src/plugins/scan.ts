import { readdir, readFile, realpath } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'

import { type LoadPluginsResult, loadPlugins } from './load.js'
import { resolvePlugin } from './resolve.js'

/**
 * Finding installed plugins by the `"portara": { "plugin": 1 }` marker in their
 * `package.json`. Reading only: nothing here imports plugin code.
 */

/** A package carrying the plugin marker. */
export interface FoundPlugin {
  name: string
  version: string
  /** The package directory, as found (not symlink-resolved). */
  dir: string
}

/**
 * Walk `node_modules` directories upward from `startDir`, the walk the loader
 * uses for package names, and keep every direct child (`<pkg>` or
 * `<@scope>/<pkg>`) whose `package.json` has `portara.plugin === 1`. A package's
 * own nested `node_modules` is not searched. The first occurrence of a name wins
 * (the nearest, as resolution would pick it); the result is sorted by name.
 */
export async function scanPlugins(startDir: string): Promise<FoundPlugin[]> {
  const found = new Map<string, FoundPlugin>()
  let current = resolve(startDir)
  for (;;) {
    for (const dir of await packageDirs(join(current, 'node_modules'))) {
      const packageJson = await readPackageJson(dir)
      if (packageJson === undefined || !isMarked(packageJson)) continue
      const name =
        typeof packageJson['name'] === 'string' && packageJson['name'] !== ''
          ? packageJson['name']
          : relative(join(current, 'node_modules'), dir).split(sep).join('/')
      if (found.has(name)) continue
      const version = typeof packageJson['version'] === 'string' ? packageJson['version'] : ''
      found.set(name, { name, version, dir })
    }
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return [...found.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

/** A found plugin as a `./` or `../` spec relative to `cwd`, so the loader takes exactly that directory. */
export function pluginSpec(dir: string, cwd: string): string {
  const rel = relative(cwd, dir).split(sep).join('/')
  return rel.startsWith('../') ? rel : `./${rel}`
}

/**
 * The registry for the commands that run without a pipeline (`connectors list`,
 * `draft`): the built-ins plus every `--plugin`, and with `--all-plugins` every
 * plugin the marker scan finds from `cwd` (one whose real folder a `--plugin`
 * already names is not loaded twice); a scanned plugin's `spec` is its package name. Issues have
 * `path: ''`.
 */
export async function registryFromFlags(
  opts: { plugin?: string[]; allPlugins?: boolean },
  cwd: string,
): Promise<LoadPluginsResult> {
  const named = opts.plugin ?? []
  const specs = [...named]
  /** The path spec a scanned plugin is loaded by -> its package name, the spec a recipe names it by. */
  const scannedNames = new Map<string, string>()
  if (opts.allPlugins === true) {
    // A named plugin is matched by its real folder, however it was spelled; one
    // that does not resolve is left to the loader to report.
    const namedDirs = new Set<string>()
    for (const spec of named) {
      const resolved = await resolvePlugin(spec, cwd, cwd)
      if (resolved.ok) namedDirs.add(await realOrSelf(resolved.value.dir))
    }
    for (const p of await scanPlugins(cwd)) {
      if (namedDirs.has(await realOrSelf(p.dir))) continue
      const spec = pluginSpec(p.dir, cwd)
      specs.push(spec)
      scannedNames.set(spec, p.name)
    }
  }
  const result = await loadPlugins(specs, cwd, { pathPrefix: '', cwd })
  if (result.ok) {
    for (const p of result.registry.plugins) p.spec = scannedNames.get(p.spec) ?? p.spec
  }
  return result
}

async function realOrSelf(dir: string): Promise<string> {
  return realpath(dir).catch(() => dir)
}

/** The package directories directly under one `node_modules`; none when it is absent or unreadable. */
async function packageDirs(nodeModules: string): Promise<string[]> {
  const dirs: string[] = []
  for (const name of await listDir(nodeModules)) {
    if (name.startsWith('@')) {
      for (const inner of await listDir(join(nodeModules, name)))
        dirs.push(join(nodeModules, name, inner))
    } else {
      dirs.push(join(nodeModules, name))
    }
  }
  return dirs
}

/** Entry names of a directory, dot-entries left out (`.bin`, `.pnpm`, `.modules.yaml`). */
async function listDir(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).filter((n) => !n.startsWith('.')).sort()
  } catch {
    return []
  }
}

/** The parsed `package.json` in `dir`, read through a symlink; `undefined` when absent, unreadable or not an object. */
async function readPackageJson(dir: string): Promise<Record<string, unknown> | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

function isMarked(packageJson: Record<string, unknown>): boolean {
  const portara = packageJson['portara']
  return (
    typeof portara === 'object' &&
    portara !== null &&
    (portara as Record<string, unknown>)['plugin'] === 1
  )
}
