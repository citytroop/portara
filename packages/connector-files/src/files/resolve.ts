import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { glob } from 'tinyglobby'

import type { FileRef } from '../plan.js'

import { FileAccessError } from '../errors.js'

export interface FileDeps {
  cwd(): string
  /** Absolute paths of the files matching `pattern` under `cwd`. */
  glob(pattern: string, cwd: string): Promise<string[]>
}

export function defaultFileDeps(): FileDeps {
  return {
    cwd: () => process.cwd(),
    glob: (pattern, cwd) => glob(pattern, { cwd, absolute: true, onlyFiles: true, dot: false }),
  }
}

const GLOB_CHARS = /[*?[\]{}]/

async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

async function fingerprint(path: string, cwd: string): Promise<FileRef> {
  let s
  try {
    s = await stat(path)
  } catch (err) {
    throw new FileAccessError(path, (err as Error).message)
  }
  if (!s.isFile()) throw new FileAccessError(path, 'not a regular file')
  return {
    name: relative(cwd, path).split(sep).join('/'),
    path,
    size: s.size,
    mtime: s.mtime.toISOString(),
    hash: await sha256File(path),
  }
}

/** Every file `pattern` names, sorted by name so the order is identical on every run. */
export async function resolveFiles(pattern: string, deps: FileDeps): Promise<FileRef[]> {
  const cwd = deps.cwd()
  const paths = GLOB_CHARS.test(pattern)
    ? await deps.glob(pattern, cwd)
    : [isAbsolute(pattern) ? pattern : resolve(cwd, pattern)]
  if (paths.length === 0) throw new FileAccessError(pattern, 'no file matches')
  const refs = await Promise.all(paths.map((p) => fingerprint(p, cwd)))
  return refs.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}
