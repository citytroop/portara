import type { RestProfile, StreamPlan, WindowSpec } from '@portara-io/connector-rest'
import type { JsonObject } from '@portara-io/core'

import { ExtractionError, parseDuration } from '@portara-io/connector-rest'

import type { BookshelfConfig } from './config.js'

import { manifest } from './manifest.js'

const DEFAULT_BASE_URL = 'https://api.bookshelf.example/v1'
const DEFAULT_PAGE_SIZE = 100
const DEFAULT_OVERLAP = '1h'

/** Where the records sit in a response body: `{ "data": [ … ], "meta": { … } }`. */
const RECORDS = '$.data[*]'

/**
 * One API record to one row. The row's field names are the connector's own
 * (camelCase), so a change in the API's spelling does not reach the pipeline.
 * A record without an id or a timestamp fails the run: a row that cannot be
 * keyed or placed in time is never emitted, and never skipped in silence.
 */
export function mapBook(raw: JsonObject): JsonObject {
  const id = raw['id']
  if (typeof id !== 'string' || id === '') {
    throw new ExtractionError(RECORDS, 'a book has no string "id"')
  }
  const updatedAt = raw['updated_at']
  if (typeof updatedAt !== 'string' || Number.isNaN(Date.parse(updatedAt))) {
    throw new ExtractionError(RECORDS, `book ${id} has no valid "updated_at"`)
  }
  return {
    id,
    title: raw['title'] ?? null,
    author: raw['author'] ?? null,
    isbn: raw['isbn'] ?? null,
    publishedYear: raw['published_year'] ?? null,
    pages: raw['pages'] ?? null,
    updatedAt,
  }
}

/** The one stream of this connector: `GET /books`, paged, filtered by `updated_since`. */
function booksStream(config: BookshelfConfig): StreamPlan {
  const start = config.incremental?.start
  // `window.from` in the request below is the last cursor minus the overlap,
  // or `start` on a first read. With neither, the engine drops the parameter.
  const window: WindowSpec = {
    format: 'date-time',
    zone: 'utc',
    overlapMs: parseDuration(config.incremental?.overlap ?? DEFAULT_OVERLAP),
    ...(start === undefined ? {} : { start }),
  }
  return {
    descriptor: {
      name: 'books',
      supportsIncremental: true,
      cursorField: 'updatedAt',
      keyFields: ['id'],
    },
    requests: [
      {
        request: {
          path: '/books',
          query: { sort: 'updated_at', updated_since: '{{ window.from }}' },
        },
        bucket: 'books',
        vars: {},
      },
    ],
    records: RECORDS,
    pagination: {
      strategy: 'page',
      param: 'page',
      sizeParam: 'per_page',
      size: config.pageSize ?? DEFAULT_PAGE_SIZE,
      totalPagesPath: '$.meta.total_pages',
      stopAt: 'total-pages',
    },
    mapRow: mapBook,
    // The idempotency key: a hash of the stream name and the book's id.
    key: { kind: 'natural', fields: ['id'] },
    // Every batch carries the largest `updatedAt` seen so far as its cursor.
    cursorField: 'updatedAt',
    window,
    retainRaw: config.retainRaw ?? false,
  }
}

/**
 * The Bookshelf profile. The REST engine does the HTTP calls, paging, retries,
 * caching, keys and cursors; the profile only says what to ask for and how a
 * record becomes a row.
 */
export const bookshelfProfile: RestProfile<BookshelfConfig> = {
  manifest,
  http: (config) => ({
    auth: { strategy: 'bearer', token: config.token },
    ...(config.cache === undefined ? {} : { cache: config.cache }),
  }),
  plan: async (config) => ({
    baseUrl: config.baseUrl ?? DEFAULT_BASE_URL,
    streams: [booksStream(config)],
  }),
}
