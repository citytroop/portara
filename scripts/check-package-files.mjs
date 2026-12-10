#!/usr/bin/env node
// Checks what each publishable workspace package would put in its npm tarball.
//
//   node scripts/check-package-files.mjs          one line per package, exit 1 on any problem
//   node scripts/check-package-files.mjs --json   the same result as JSON on stdout
//
// A package is publishable when its package.json does not say "private": true.
// For each one this runs `npm pack --dry-run --json` (nothing is written) and
// fails when the tarball lacks a required file or holds a forbidden one.
// Run `pnpm build` first: the entry files under dist/ must exist.

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const asJson = process.argv.includes('--json')

const REQUIRED = ['package.json', 'README.md', 'LICENSE', 'NOTICE']
const FORBIDDEN_DIRS = ['src', 'test', 'fixtures', 'node_modules']

/** The reason a tarball path is forbidden, or undefined when it is fine. `*.map` is allowed. */
function forbiddenReason(path) {
  const segments = path.split('/')
  const base = segments.at(-1) ?? ''
  const dir = segments.slice(0, -1).find((segment) => FORBIDDEN_DIRS.includes(segment))
  if (dir !== undefined) return `under ${dir}/`
  if (base.startsWith('.env')) return 'an .env file'
  if (base.toLowerCase().endsWith('.pem')) return 'a .pem file'
  if (/^tsconfig.*\.json$/.test(base)) return 'a tsconfig file'
  if (/\.test\./.test(base)) return 'a test file'
  return undefined
}

/** The workspace folders named by pnpm-workspace.yaml (`dir/*` globs and plain folders). */
function workspaceDirs() {
  const yaml = readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8')
  const dirs = []
  let inPackages = false
  for (const line of yaml.split('\n')) {
    if (/^packages:\s*$/.test(line)) {
      inPackages = true
      continue
    }
    if (inPackages && /^\S/.test(line)) inPackages = false
    const match = inPackages ? /^\s*-\s*['"]?([^'"#\s]+)['"]?/.exec(line) : null
    if (match === null) continue
    const glob = match[1]
    if (glob.endsWith('/*')) {
      const parent = glob.slice(0, -2)
      if (!existsSync(join(root, parent))) continue
      for (const name of readdirSync(join(root, parent)).sort()) dirs.push(posix.join(parent, name))
    } else if (!glob.includes('*')) {
      dirs.push(glob)
    } else {
      throw new Error(
        `pnpm-workspace.yaml: unsupported glob "${glob}" (only "dir/*" and plain folders)`,
      )
    }
  }
  return dirs.filter((dir) => {
    const manifest = join(root, dir, 'package.json')
    return existsSync(manifest) && statSync(manifest).isFile()
  })
}

/** Every file path a manifest names as an entry point: `main`, `types`, `bin` and the leaves of `exports`. */
function entryFiles(manifest) {
  const found = new Set()
  const visit = (value) => {
    if (typeof value === 'string') found.add(posix.normalize(value))
    else if (value !== null && typeof value === 'object') Object.values(value).forEach(visit)
  }
  visit(manifest.main)
  visit(manifest.types)
  visit(manifest.bin)
  visit(manifest.exports)
  return [...found]
}

function checkPackage(dir) {
  const manifest = JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'))
  const problems = []
  let packed
  try {
    const stdout = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
      cwd: join(root, dir),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    packed = JSON.parse(stdout)[0]
  } catch (error) {
    const detail = error instanceof Error ? error.message.split('\n')[0] : String(error)
    return {
      name: manifest.name,
      dir,
      ok: false,
      fileCount: 0,
      unpackedSize: 0,
      problems: [`npm pack failed: ${detail}`],
    }
  }
  const paths = packed.files.map((file) => file.path)
  const present = new Set(paths)

  for (const file of REQUIRED) if (!present.has(file)) problems.push(`missing ${file}`)
  for (const entry of entryFiles(manifest)) {
    if (entry.includes('*')) {
      const prefix = entry.slice(0, entry.indexOf('*'))
      if (!paths.some((path) => path.startsWith(prefix)))
        problems.push(`missing any file for the entry pattern ${entry}`)
    } else if (!present.has(entry)) {
      problems.push(`missing the entry file ${entry}`)
    }
  }
  for (const path of paths) {
    const reason = forbiddenReason(path)
    if (reason !== undefined) problems.push(`contains ${path} (${reason})`)
  }

  return {
    name: manifest.name,
    dir,
    ok: problems.length === 0,
    fileCount: paths.length,
    unpackedSize: packed.unpackedSize,
    problems,
  }
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const skipped = []
const results = []
for (const dir of workspaceDirs()) {
  const manifest = JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'))
  if (manifest.private === true) skipped.push({ name: manifest.name, dir })
  else results.push(checkPackage(dir))
}
const failed = results.filter((result) => !result.ok)
const ok = failed.length === 0 && results.length > 0

if (asJson) {
  process.stdout.write(
    `${JSON.stringify({ ok, packages: results, skippedPrivate: skipped }, null, 2)}\n`,
  )
} else {
  const width = Math.max(0, ...results.map((result) => result.name.length))
  for (const result of results) {
    const status = result.ok ? 'ok  ' : 'FAIL'
    console.log(
      `${status} ${result.name.padEnd(width)}  ${String(result.fileCount).padStart(3)} files  ${formatSize(result.unpackedSize).padStart(9)}`,
    )
    for (const problem of result.problems) console.log(`       - ${problem}`)
  }
  console.log(`skipped (private): ${skipped.map((entry) => entry.name).join(', ') || 'none'}`)
  if (results.length === 0) console.log('pack:check failed: no publishable package found')
  else if (ok) console.log(`pack:check passed: ${results.length} packages`)
  else
    console.log(`pack:check failed: ${failed.length} of ${results.length} packages have problems`)
}
process.exit(ok ? 0 : 1)
