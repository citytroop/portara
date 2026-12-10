import type { CacheConfig } from '@portara-io/connector-rest'

import { compileValidator } from '@portara-io/core'

import { configSchema } from './manifest.js'

/**
 * The `type: bookshelf` YAML block, as the engine receives it. It mirrors
 * `configSchema` in `manifest.ts`; the defaults are resolved in `profile.ts`.
 */
export interface BookshelfConfig {
  /** The API token, sent as `Authorization: Bearer <token>`. */
  token: string
  /** Default `https://api.bookshelf.example/v1`. */
  baseUrl?: string
  /** Books per request, 1..200. Default 100. */
  pageSize?: number
  /** Keep the API's own record in `meta.raw`. Default false. */
  retainRaw?: boolean
  cache?: CacheConfig
  /** The pipeline's top-level `incremental:` block; the CLI folds it in here. */
  incremental?: {
    /** First `updated_since` when there is no cursor yet. Default: none, the whole catalogue. */
    start?: string
    /** How far before the last cursor a resume re-reads. Default 1h. */
    overlap?: string
  }
}

export const validateBookshelfConfig = compileValidator<BookshelfConfig>(configSchema)
