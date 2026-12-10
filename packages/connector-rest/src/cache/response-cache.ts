import { canonicalize } from '@portara-io/core'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { CacheMode } from '../config.js'
import type { HttpRequest, HttpResponse } from '../http/request.js'

import { ReplayMissError } from '../errors.js'

interface Entry {
  key: string
  /** Identity of the request that produced this response — never headers (auth lives there). */
  request: Pick<HttpRequest, 'method' | 'url'> &
    Partial<Pick<HttpRequest, 'body' | 'form' | 'query'>>
  response: Pick<HttpResponse, 'body' | 'headers' | 'status'>
  fetchedAt: string
}

export interface ResponseCacheOptions {
  mode: CacheMode
  ttlMs: number
  now: () => Date
}

/**
 * Disk-backed HTTP response cache keyed by `requestKey`. One JSON file per entry
 * under `dir`. Modes:
 * - `read-through`: serve fresh hits, fetch+store on miss/stale.
 * - `replay`: serve any stored entry regardless of TTL; miss throws `ReplayMissError`.
 * - `record`: never read, always write (force a full re-fetch while refreshing fixtures).
 * - `off`: never read, never write.
 */
export class ResponseCache {
  private hits = 0
  private misses = 0
  private writes = 0

  constructor(
    private readonly dir: string,
    private readonly opts: ResponseCacheOptions,
  ) {}

  stats(): { hits: number; misses: number; writes: number } {
    return { hits: this.hits, misses: this.misses, writes: this.writes }
  }

  async get(key: string, req: HttpRequest): Promise<HttpResponse | undefined> {
    if (this.opts.mode === 'off' || this.opts.mode === 'record') return undefined

    const entry = await this.read(key)
    const fresh =
      entry !== undefined &&
      (this.opts.mode === 'replay' ||
        this.opts.now().getTime() - Date.parse(entry.fetchedAt) <= this.opts.ttlMs)

    if (!fresh) {
      if (this.opts.mode === 'replay') throw new ReplayMissError(key, req)
      this.misses++
      return undefined
    }
    this.hits++
    return { ...entry.response, fetchedAt: entry.fetchedAt, fromCache: true }
  }

  async put(key: string, req: HttpRequest, res: HttpResponse): Promise<void> {
    if (this.opts.mode === 'off' || this.opts.mode === 'replay') return
    if (res.status < 200 || res.status >= 300) return

    await mkdir(this.dir, { recursive: true })
    const entry: Entry = {
      key,
      request: {
        method: req.method,
        url: req.url,
        ...(req.query !== undefined ? { query: req.query } : {}),
        ...(req.body !== undefined ? { body: req.body } : {}),
        ...(req.form !== undefined ? { form: req.form } : {}),
      },
      response: { status: res.status, headers: res.headers, body: res.body },
      fetchedAt: res.fetchedAt,
    }
    await writeFile(this.entryPath(key), JSON.stringify(canonicalize(entry), null, 2), 'utf8')
    this.writes++
  }

  private entryPath(key: string): string {
    return join(this.dir, `${key}.json`)
  }

  private async read(key: string): Promise<Entry | undefined> {
    try {
      return JSON.parse(await readFile(this.entryPath(key), 'utf8')) as Entry
    } catch {
      return undefined
    }
  }
}
