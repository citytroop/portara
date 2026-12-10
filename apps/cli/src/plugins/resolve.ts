import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

/**
 * Finding a plugin's entry file from its spec in `plugins:` or `--plugin`.
 * Path and `package.json` logic only: nothing here imports plugin code.
 *
 * Why not `createRequire().resolve`: packages that publish `exports` with only
 * `types` and `import` conditions make `require.resolve` fail with
 * ERR_PACKAGE_PATH_NOT_EXPORTED, so the `package.json` is read by hand.
 */

export interface ResolvedPlugin {
  /** The spec as written in the pipeline or on the command line. */
  spec: string
  /** The package directory, as found (not symlink-resolved). */
  dir: string
  packageJson: Record<string, unknown>
  /** Absolute path of the entry file. */
  entry: string
}

export type ResolveResult = { ok: true; value: ResolvedPlugin } | { ok: false; message: string }

/** A spec is a path relative to `baseDir` only when it starts with `./` or `../`; anything else is a package name. */
export function isRelativeSpec(spec: string): boolean {
  return spec.startsWith('./') || spec.startsWith('../')
}

/**
 * Resolve a plugin spec to its package directory and entry file. A relative
 * path resolves against `baseDir`; a package name is looked up by walking
 * `node_modules` upward from `baseDir`, then from `cwd`.
 */
export async function resolvePlugin(
  spec: string,
  baseDir: string,
  cwd: string = process.cwd(),
): Promise<ResolveResult> {
  if (!isRelativeSpec(spec) && !isValidPackageName(spec)) {
    return {
      ok: false,
      message: `plugin "${spec}" is not a valid package name or ./ path (use "name", "@scope/name", "./dir" or "../dir")`,
    }
  }
  let dir: string
  let packageJson: Record<string, unknown>
  if (isRelativeSpec(spec)) {
    dir = resolve(baseDir, spec)
    const read = await readPackageJson(dir)
    if (read === undefined) {
      return { ok: false, message: `plugin "${spec}": no package.json in ${dir}` }
    }
    if (read instanceof Error) {
      return {
        ok: false,
        message: `plugin "${spec}": cannot read ${join(dir, 'package.json')}: ${read.message}`,
      }
    }
    packageJson = read
  } else {
    const found = (await findInNodeModules(spec, baseDir)) ?? (await findInNodeModules(spec, cwd))
    if (found === undefined) {
      const localFolder = (await readPackageJson(resolve(baseDir, spec))) !== undefined
      const hint = localFolder ? ` (for a local folder write ./${spec})` : ''
      return {
        ok: false,
        message: `plugin "${spec}" is not installed; install it next to the pipeline: npm install ${spec}${hint}`,
      }
    }
    if (found.packageJson instanceof Error) {
      return {
        ok: false,
        message: `plugin "${spec}": cannot read ${join(found.dir, 'package.json')}: ${found.packageJson.message}`,
      }
    }
    dir = found.dir
    packageJson = found.packageJson
  }
  const entryPath = selectEntry(packageJson)
  if (entryPath === undefined) {
    const message =
      packageJson['exports'] === undefined
        ? `plugin "${spec}": package.json in ${dir} declares no entry ("exports" or "main")`
        : `plugin "${spec}": "exports" in ${dir}/package.json has no match for the root entry under the conditions ${ENTRY_CONDITIONS.map((c) => `"${c}"`).join(', ')} ("main" is not used when "exports" is present)`
    return { ok: false, message }
  }
  return { ok: true, value: { spec, dir, packageJson, entry: resolve(dir, entryPath) } }
}

/**
 * A package name: `name` or `@scope/name`. Checked before any filesystem access,
 * so a spec such as `..` or `x/../../y` cannot escape `node_modules`.
 */
function isValidPackageName(spec: string): boolean {
  if (spec.includes('\\')) return false
  const segments = spec.split('/')
  const validSegment = (s: string): boolean => s !== '' && s !== '.' && s !== '..'
  if (spec.startsWith('@')) {
    const [scope = '', name = ''] = segments
    return segments.length === 2 && validSegment(scope.slice(1)) && validSegment(name)
  }
  return segments.length === 1 && validSegment(spec)
}

async function findInNodeModules(
  name: string,
  from: string,
): Promise<{ dir: string; packageJson: Record<string, unknown> | Error } | undefined> {
  let current = resolve(from)
  for (;;) {
    const dir = join(current, 'node_modules', name)
    const packageJson = await readPackageJson(dir)
    if (packageJson !== undefined) return { dir, packageJson }
    const parent = dirname(current)
    if (parent === current) return undefined
    current = parent
  }
}

/** The parsed `package.json` in `dir`; `undefined` when there is none; an `Error` when it is unreadable or not an object. */
async function readPackageJson(dir: string): Promise<Record<string, unknown> | Error | undefined> {
  let text: string
  try {
    text = await readFile(join(dir, 'package.json'), 'utf8')
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined
    return err instanceof Error ? err : new Error(String(err))
  }
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return new Error('not a JSON object')
    }
    return parsed as Record<string, unknown>
  } catch (err) {
    return err instanceof Error ? err : new Error(String(err))
  }
}

/** The conditions an ESM import under Node matches, in the order a conditions object is read. */
const ENTRY_CONDITIONS = ['import', 'node', 'default'] as const

/**
 * The root entry as Node's ESM resolver picks it: `exports` (a string, an
 * array of fallbacks, or a conditions object, `exports['.']` when it has
 * subpaths), with conditions read recursively in the object's own key order and
 * only `import`, `node` and `default` matching (`types`, `require` and others
 * are skipped). `main` is used only when `exports` is absent.
 */
function selectEntry(packageJson: Record<string, unknown>): string | undefined {
  const exportsField = packageJson['exports']
  if (exportsField !== undefined) {
    const root =
      isRecord(exportsField) && Object.keys(exportsField).some((k) => k.startsWith('.'))
        ? exportsField['.']
        : exportsField
    return exportTarget(root)
  }
  const main = packageJson['main']
  return typeof main === 'string' && main !== '' ? main : undefined
}

/** A target of `exports`: a string, an array tried in order, or a conditions object read recursively. */
function exportTarget(target: unknown): string | undefined {
  if (typeof target === 'string') return target
  if (Array.isArray(target)) {
    for (const t of target) {
      const found = exportTarget(t)
      if (found !== undefined) return found
    }
    return undefined
  }
  if (isRecord(target)) {
    for (const [condition, value] of Object.entries(target)) {
      if (!(ENTRY_CONDITIONS as readonly string[]).includes(condition)) continue
      const found = exportTarget(value)
      if (found !== undefined) return found
    }
  }
  return undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
