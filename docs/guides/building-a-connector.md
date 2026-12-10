# Building a connector

This guide shows how to add your own data source or destination to Portara, in your
own project, without changing Portara itself. It builds one small connector from
start to finish. The finished code is in
[`examples/connector-example`](../../examples/connector-example), and every code
block below is copied from it.

If you are an AI coding agent, the last section,
[For AI coding agents](#for-ai-coding-agents), is a checklist you can follow on its own.

## 1. What a connector is

Portara moves data in three steps, each a separate command:

1. `portara extract` reads a **source** and writes rows to a file.
2. `portara transform` cleans those rows (optional).
3. `portara load` writes the rows to a **destination**.

The file between the steps is NDJSON: plain text, one JSON object per line.

A **connector** is the code that knows one system. There are two kinds:

- A **source** reads rows from somewhere: an API, a file, a database.
- A **destination** writes rows somewhere: a database table, a file.

In the code a connector is called an **engine**. An engine has an **id**, such as
`csv` or `rest`. A **pipeline** is the YAML file that describes one job, and it picks
its engines by id: `source: { type: rest, … }`.

Some engines are **built in**: they ship inside the `portara` command. Any other
engine comes from a **plugin**, which is an ordinary npm package that the pipeline
names under `plugins:`.

### Three ways to make one, cheapest first

**1. YAML only.** Portara ships generic engines: `rest` for JSON REST APIs, `csv`,
`xlsx`, `json`, `flr` (fixed-length records), `xml` and `pdf` for files, `postgres`
and `mysql` for databases. You describe your source in the pipeline file and write no
code. Choose this when the source is ordinary: for an API, one request per stream, a
standard way to sign in, a standard way to page, and records you can use as they come.
Run `portara connectors list --json` to see every option of every engine.

**2. A profile on a generic engine.** A **profile** is a small piece of code that
tells a generic engine what to do for one particular system. The generic engine keeps
doing the hard parts (HTTP calls, paging, retries, caching, keys, cursors). Your
profile says which requests to send and how one record becomes one row. Choose this
when YAML is not enough: you want to rename or check fields, the requests depend on
something you must look up first, or you want users to write three lines of YAML
instead of thirty. This guide builds a profile.

**3. A full engine from scratch.** You implement the whole source interface yourself:
`discover()` lists the streams and `read()` yields batches of rows. Choose this only
when no generic engine fits, for example a protocol that is neither a JSON REST API,
nor a file, nor SQL. It is the most work and the easiest to get wrong. The recipe is in
[AGENTS.md](../../AGENTS.md), "Recipe: add a source engine".

## 2. Walk-through: the Bookshelf connector

We build a source for the **Bookshelf API**. The API is invented for this guide. It
does not exist, and `api.bookshelf.example` is a reserved host name that never
resolves. It has one endpoint:

```
GET https://api.bookshelf.example/v1/books?page=1&per_page=100&sort=updated_at&updated_since=2026-01-01T00:00:00.000Z
Authorization: Bearer <token>
```

A response looks like this (from `test/fixtures/books-page-2.json`):

```json
{
  "data": [
    {
      "id": "bk_0004",
      "title": "The Clockmaker's Garden",
      "author": "Jonas Lindqvist",
      "isbn": "978-0-00-000004-2",
      "published_year": 2023,
      "pages": 264,
      "updated_at": "2026-03-05T12:40:00Z"
    },
    …
  ],
  "meta": { "page": 2, "per_page": 3, "total_pages": 2 }
}
```

Three facts about the API shape the connector:

- Every book has a stable `id`. That becomes the row's key.
- The list comes in pages, and `meta.total_pages` says how many there are.
- Every book has `updated_at`, and `updated_since` filters on it. That lets a later
  run ask only for what changed.

### 2.1 Set up the project

**The Portara packages are not on npm yet.** Until they are, you cannot install them
into a separate project. Work inside a clone of the Portara repository instead: copy
`examples/connector-example` to a new folder next to it, add that folder to
`pnpm-workspace.yaml`, and run `pnpm install`. Everything else in this guide is the
same in both cases.

You need Node 22.12 or newer. The project is an ES module package written in
TypeScript. This is its `package.json`:

```json
{
  "name": "@portara-io/connector-example",
  "version": "0.0.0",
  "private": true,
  "description": "Reference Portara connector: a source for the fictional Bookshelf API, built as a profile on the generic REST engine and shipped as a plugin",
  "license": "Apache-2.0",
  "type": "module",
  "engines": {
    "node": ">=22.12"
  },
  "portara": {
    "plugin": 1
  },
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js",
      "default": "./dist/index.js"
    }
  },
  "files": [
    "dist"
  ],
  "scripts": {
    "build": "tsdown",
    "test": "vitest run",
    "typecheck": "tsc --noEmit",
    "mock": "node scripts/mock-server.mjs"
  },
  "dependencies": {
    "@portara-io/connector-rest": "workspace:*"
  },
  "peerDependencies": {
    "@portara-io/core": "workspace:*"
  },
  "devDependencies": {
    "@portara-io/core": "workspace:*",
    "@portara-io/testkit": "workspace:*",
    "@types/node": "^22.19.15",
    "tsdown": "^0.23.0",
    "typescript": "^5.9.3",
    "vitest": "^5.0.1"
  }
}
```

What matters in it:

- **`"portara": { "plugin": 1 }`** is the **marker**. `portara plugins list` finds
  installed plugins by it, without running their code.
- **`@portara-io/core` is a peer dependency.** `core` holds the shared types and
  rules. A peer dependency means "use the copy the host already has", so your plugin
  and the `portara` command share one copy. It is also a dev dependency, so you can
  build and test. Never list it under `dependencies`.
- **`@portara-io/connector-rest` is a normal dependency**, because this connector is a
  profile on the REST engine.
- **`@portara-io/testkit`** is the test helper package. It is a dev dependency only.
- **`workspace:*`** only works inside the Portara repository. In a separate project,
  once the packages are published, write a normal version range in its place (the
  current version with a `^` in front). Give the package your own name, and remove
  `"private": true` if you mean to publish it.
- **`exports`** must point at built JavaScript. `portara` loads the plugin with
  `import()` and does not compile TypeScript.

Copy `tsconfig.json`, `tsdown.config.ts` (the build) and `vitest.config.ts` (the tests)
from the example as they are.

The files we are going to write:

```
src/manifest.ts     what the connector is and which YAML options it takes
src/config.ts       the TypeScript type of those options
src/profile.ts      what to ask the API for, and how a record becomes a row
src/index.ts        the engine and the plugin export
test/fixtures/      recorded API responses
test/helpers.ts     a fake fetch that answers from the fixtures
test/contract.test.ts, test/golden.test.ts, test/read.test.ts, test/plugin.test.ts
```

### 2.2 The manifest

The **manifest** is a static description of the connector: its id, its kind, what it
can do, and a **JSON Schema** of the YAML options it accepts. Portara uses it to check
a pipeline (`portara validate`), to list connectors, and to ask the right questions
when it drafts a pipeline for a user. Document your options here, in `description`
fields, and not in a separate text.

From `src/manifest.ts`, the schema of the options:

```ts
export const configSchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  required: ['token'],
  additionalProperties: false,
  properties: {
    token: {
      type: 'string',
      minLength: 1,
      description:
        'Bookshelf API token, sent as the bearer token. Use ${env.NAME}; never commit the value.',
      'x-portara': { ask: 'secret' },
    },
    baseUrl: {
      type: 'string',
      format: 'uri',
      description: 'Root of the API. Default https://api.bookshelf.example/v1.',
    },
    pageSize: {
      type: 'integer',
      minimum: 1,
      maximum: 200,
      description: 'Books per request. Default 100; the API allows at most 200.',
    },
    …
    incremental: {
      type: 'object',
      additionalProperties: false,
      description:
        "The pipeline's top-level incremental: block. The cursor field is always updatedAt.",
      properties: {
        start: {
          type: 'string',
          minLength: 1,
          description:
            'First updated_since when there is no cursor yet: an ISO date or date-time. Default: none, the whole catalogue is read.',
        },
        overlap: {
          ...duration,
          description: 'How far before the last cursor a resume re-reads. Default 1h.',
        },
      },
    },
  },
}
```

Points to copy:

- `additionalProperties: false` makes a mistyped option an error, not something
  silently ignored.
- `'x-portara': { ask: 'secret' }` marks the token as a secret, so Portara's drafting
  tool asks for an environment variable name and never for the value.
- `incremental` is declared here although users write it at the top level of the
  pipeline, not inside `source:`. Portara copies the top-level `incremental:` and
  `key:` blocks into the options it hands your engine. A block you do not declare is
  rejected. This connector does not declare `key`, because it always keys on `id`.

And the manifest itself:

```ts
export const manifest: ConnectorManifest = {
  manifestVersion: 1,
  id: 'bookshelf',
  kind: 'source',
  displayName: 'Bookshelf API (example)',
  version,
  description:
    'Reference connector for a fictional API: the books of a Bookshelf catalogue, read page by page and incrementally by updatedAt. A profile on the generic REST engine.',
  interface: 'api',
  configSchema,
  capabilities: {
    incremental: true,
    cursorKinds: ['timestamp', 'none'],
    declaredSchema: false,
    rawResponseCache: true,
  },
  examples: [
    {
      title: 'Every book changed since the start of 2026, 100 per request',
      config: {
        token: '${env.BOOKSHELF_TOKEN}',
        pageSize: 100,
        incremental: { start: '2026-01-01', overlap: '1h' },
      },
    },
  ],
}
```

- `id` is what users write as `type:` in a pipeline. It must not be an id that is
  already taken (see [the rules](#3-the-rules-a-connector-must-keep)).
- `capabilities.cursorKinds` lists the kinds of cursor the engine can emit. A
  **cursor** is a bookmark: "I have read up to here". The REST engine emits
  `timestamp` cursors, and `none` when there is nothing to bookmark yet.
- `examples` needs at least one complete, valid set of options. People and tools
  start from it.

`src/config.ts` holds the same options as a TypeScript type, and a validator built
from the schema:

```ts
export interface BookshelfConfig {
  /** The API token, sent as `Authorization: Bearer <token>`. */
  token: string
  /** Default `https://api.bookshelf.example/v1`. */
  baseUrl?: string
  /** Books per request, 1..200. Default 100. */
  pageSize?: number
  …
}

export const validateBookshelfConfig = compileValidator<BookshelfConfig>(configSchema)
```

### 2.3 The profile

A REST profile is an object with three parts:

- `manifest`: the manifest above.
- `http(config)`: how to sign in, and optional cache, rate limit and retry settings.
- `plan(config)`: the **plan**, which is the base URL and a list of **streams**. A
  stream is one named set of rows, like a table. Ours has one: `books`.

From `src/profile.ts`:

```ts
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
```

`auth: { strategy: 'bearer', … }` uses one of the REST engine's ready-made sign-in
strategies. The others are `api-key`, `signed-bearer`, `oauth2-client-credentials` and
`jwt-rs256`. An API key in a header would be
`{ strategy: 'api-key', in: 'header', name: 'X-Api-Key', value: config.token }`.

The plan of the one stream:

```ts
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
```

Field by field:

- **`descriptor`** is what the stream tells the outside world: its name, whether it
  can resume from a cursor, and which fields are the key and the cursor.
- **`requests`** is the list of requests to send. One is enough here. `bucket` is a
  name for rate limiting and can be the stream name. `vars` holds extra values for
  `{{ … }}` placeholders.
- **`{{ window.from }}`** is a placeholder the engine fills in. On the first run it is
  `incremental.start`. On a later run it is the saved cursor minus the overlap. If
  there is neither, the engine leaves the whole `updated_since` parameter out.
- **`records`** is a JSONPath, a small path language for JSON. `RECORDS` is
  `'$.data[*]'`: each element of the `data` array is one record.
- **`pagination`** picks a ready-made paging strategy. `page` sends `page=1`,
  `page=2`, and so on. With `stopAt: 'total-pages'` it stops at the number found at
  `totalPagesPath`. The other strategies are `offset`, `cursor`, `continuation-key`
  and `last-record`.
- **`mapRow`** turns one API record into one row. See below.
- **`key`** says how to compute the **idempotency key**. This is a fixed-length
  fingerprint stored with every row. Two reads of the same book give the same key, so
  the destination updates the row it already has and does not insert a duplicate.
  `natural` means "hash these fields of the row". Use it when the source has a stable
  id. Without one, `{ kind: 'content-hash' }` hashes the whole row.
- **`cursorField`** names the row field the engine tracks. Each batch gets the largest
  value seen so far as its cursor.
- **`window.overlapMs`** is how far before the cursor a later run starts. It re-reads
  a little on purpose, so a book changed while the previous run was in progress is not
  missed. The repeated rows have the same keys as before, so they do no harm.
- **`retainRaw`** keeps the untouched API record next to the row, in `meta.raw`.

The mapping function:

```ts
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
```

It gives the row its own field names, so a change in the API's spelling stays inside
the connector. It also checks the two fields the connector cannot work without. A
record with no `id` cannot be keyed, so the function throws and the run stops. This is
what "fail closed" means: when something is wrong, stop with an error, never skip the
row quietly.

### 2.4 The engine and the plugin export

`createRestEngine(profile)` turns the profile into a complete source engine. The
package then exports one object named `portaraPlugin`, which is the only thing the
`portara` command reads. From `src/index.ts`:

```ts
/** The `type: bookshelf` source engine: the Bookshelf profile on the generic REST engine. */
export const bookshelfEngine: RestEngineModule<BookshelfConfig> = createRestEngine(bookshelfProfile)

…

/** What the `portara` CLI loads. It reads this one named export and no other. */
export const portaraPlugin: PortaraPlugin = {
  apiVersion: PLUGIN_API_VERSION,
  name: '@portara-io/connector-example',
  version: manifest.version,
  sources: [bookshelfEngine] as SourceEngineModule<unknown>[],
}
```

The export must be named exactly `portaraPlugin`. `name` is your package name. A
plugin can hold several engines: list more under `sources`, and destinations under
`destinations`.

Build it:

```bash
pnpm build
```

### 2.5 Recorded fixtures

Tests must never call the real API. They would be slow, they would need a secret, and
they would break whenever the data changed. Instead you save a few real responses as
JSON files and replay them. These are **recorded fixtures**. Remove anything personal
or secret before you save one.

The example has three, under `test/fixtures/`:

| File                | The request it answers                                                |
| ------------------- | --------------------------------------------------------------------- |
| `books-page-1.json` | page 1 of a full read: three books                                    |
| `books-page-2.json` | page 2 of a full read: two books                                      |
| `books-since.json`  | a resumed read, `updated_since=2026-03-05T11:00:00.000Z`: three books |

`createRestEngine` takes a second argument where you can replace `fetch`, the function
that makes HTTP calls. `test/helpers.ts` passes a fake one that picks a fixture by the
request's query:

```ts
export function bookshelfFetch(): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = []
  const fetch: FetchLike = async (url, init) => {
    const u = new URL(url)
    calls.push({ url: u, headers: Object.fromEntries(new Headers(init.headers)) })
    const page = u.searchParams.get('page')
    const since = u.searchParams.get('updated_since')
    let body: unknown
    if (u.pathname === '/v1/books') {
      if (since === null && page === '1') body = fixture('books-page-1.json')
      if (since === null && page === '2') body = fixture('books-page-2.json')
      if (since === RESUME_FROM && page === '1') body = fixture('books-since.json')
    }
    return body === undefined
      ? Response.json({ error: `no fixture for ${u.pathname}${u.search}` }, { status: 404 })
      : Response.json(body)
  }
  return { fetch, calls }
}

/** The engine module wired to a fake `fetch`, with waits between retries switched off. */
export function engineWith(fetch: FetchLike): RestEngineModule<BookshelfConfig> {
  return createRestEngine(bookshelfProfile, { fetch, sleep: async () => undefined })
}
```

A request with no fixture gets a 404, so a test fails loudly when the engine asks for
something you did not expect. The helper also fixes the clock (`now`) and uses a page
size of three, so five books make two pages.

### 2.6 The contract test

`@portara-io/testkit` ships a ready-made test suite, `sourceEngineContract`. It checks
what every source must do: a valid manifest, well-formed batches and rows, unique
keys, the same keys on a second read, a cursor on every batch, and a correct resume
from a cursor. You hand it your engine and a set of options. This is the whole of
`test/contract.test.ts`:

```ts
import { sourceEngineContract } from '@portara-io/testkit'
import { describe, expect, it } from 'vitest'

import { bookshelfFetch, config, engineWith, now } from './helpers.js'

// The shared suite every source engine must pass: manifest, batch and row
// shape, unique and repeatable keys, a cursor on every batch, resume.
sourceEngineContract({ describe, it, expect }, () => ({
  module: engineWith(bookshelfFetch().fetch),
  config,
  expectedStreams: ['books'],
  context: { sourceId: 'bookshelf', now },
}))
```

The resume check reads the stream, takes the cursor of the first batch, reads again
from it, and expects every later row to come back. That second read is the request
`books-since.json` answers. If your fixtures cannot answer it, the suite tells you
which request had no fixture.

### 2.7 The golden test

A **golden file** is a saved copy of the expected output. The test compares each run
with it. Here it pins every row and every key, because a key that changes is a
breaking change: the destination would see old rows as new ones. From
`test/golden.test.ts`:

```ts
  it('pins the rows and the keys of a full extraction', async () => {
    const ctx = makeEngineContext({ sourceId: 'bookshelf', now })
    const engine = engineWith(bookshelfFetch().fetch).create(config, ctx)
    const [books] = await engine.discover()

    // The same path `portara extract --out` takes: write NDJSON, read it back.
    const path = join(ctx.workDir, 'books.ndjson')
    await writeSourceToNdjson(engine, books as StreamDescriptor, ctx, path)
    const back = await collectNdjson(path)

    expect(back.complete).toBe(true)
    expect(back.rows.length).toBe(5)
    // The golden file holds what must never change by accident: each row's
    // payload and its idempotency key. Refresh it on purpose with UPDATE_GOLDEN=1.
    await expectGolden(
      back.rows.map((r) => ({ payload: r.payload, key: r.meta.idempotencyKey })),
      'test/golden/books.json',
    )

    // The staging file can be shared: the token never reaches it.
    expect(readFileSync(path, 'utf8')).not.toContain(TOKEN)
  })
```

The first run on your machine writes `test/golden/books.json`. Read it, check it is
what you expect, and commit it. After that a difference fails the test. When you
change the output on purpose, refresh the file with `UPDATE_GOLDEN=1 pnpm test`. On a
CI server (when the `CI` variable is set) a missing golden file is an error, so it
cannot be forgotten.

The example has two more test files. `test/read.test.ts` checks the things specific to
this connector: the two-page walk, the cursor on each batch, the resume request, the
bearer header, the row mapping, and the two failures (a record with no id, a refused
request). `test/plugin.test.ts` checks the plugin export and that the manifest's
example is valid.

Run them:

```bash
pnpm test
```

```
 Test Files  4 passed (4)
      Tests  25 passed (25)
```

### 2.8 Name the plugin in a pipeline

A pipeline loads a plugin by naming it under `plugins:`. Nothing is loaded
automatically. This is [`examples/connector-example.yml`](../../examples/connector-example.yml):

```yaml
version: 1
pipeline: connector-example
plugins: ['@portara-io/connector-example']
source:
  id: bookshelf
  type: bookshelf
  token: ${env.BOOKSHELF_TOKEN}
  baseUrl: ${env.BOOKSHELF_URL}
  pageSize: 100
incremental: { start: '2026-01-01', overlap: 1h }
target:
  id: books-file
  type: ndjson
  path: ./out/books.ndjson
  write: { mode: merge }
```

- An entry of `plugins:` is a package name, or a folder path that starts with `./` or
  `../` (relative to the pipeline file). A package name must be installed where the
  command runs: Portara looks in `node_modules` folders upward from the pipeline file,
  then upward from the current folder.
- `${env.NAME}` reads an environment variable. Keep secrets out of the file. Inside
  `{ }` braces the reference needs quotes: `{ token: "${env.BOOKSHELF_TOKEN}" }`.
- `target:` here is the built-in `ndjson` file destination.

A plugin's code runs with the same permissions as the `portara` command. Nothing
isolates it. Only name plugins you trust.

### 2.9 Run it

Because the Bookshelf API does not exist, the example includes a small stand-in server
that serves the test fixtures on your own machine. A real connector does not need one.
Start it in a second terminal, and set the two variables the pipeline reads:

```bash
node examples/connector-example/scripts/mock-server.mjs
```

```bash
export BOOKSHELF_TOKEN=any-value BOOKSHELF_URL=http://127.0.0.1:8787/v1
```

The outputs below are real. They come from a folder that holds the pipeline file and
has the built package in its `node_modules`. Inside the repository clone, `portara` is
`node apps/cli/dist/bin.js`.

**Is the plugin found, and does it load?**

```bash
portara plugins list --check
```

```
NAME                           VERSION  PATH                                        STATUS  ENGINES
@portara-io/connector-example  0.0.0    node_modules/@portara-io/connector-example  ok      source:bookshelf
```

**Is the engine listed?** `connectors list` shows the built-in engines. Add
`--plugin` to include yours:

```bash
portara connectors list --plugin @portara-io/connector-example
```

```
ID                 KIND         VERSION  ORIGIN                        NAME
rest               source       0.0.0    builtin                       Generic REST API
csv                source       0.0.0    builtin                       CSV files
…
bookshelf          source       0.0.0    @portara-io/connector-example Bookshelf API (example)
postgres           destination  0.0.0    builtin                       PostgreSQL
…
```

With `--json` the same command prints every manifest in full.

**Is the pipeline valid?** `validate` loads the plugin and checks the `source:` block
against your `configSchema`. It makes no network call.

```bash
portara validate connector-example.yml
```

```
✔ connector-example.yml: pipeline connector-example (migration) bookshelf:bookshelf → ndjson:books-file
```

A problem is reported with the place it was found, and the exit code is `3`. With
`BOOKSHELF_TOKEN` not set:

```
✖ connector-example.yml: 1 problem
  /source/token  env var BOOKSHELF_TOKEN is not set
```

**Extract.** `--out` is the NDJSON file to write. `--cursor-file` is where the cursor
is saved for the next run.

```bash
portara extract connector-example.yml --out .portara/books.ndjson --cursor-file .portara/cursors.json
```

```
✔ connector-example.yml: bookshelf (bookshelf) run 01M9GQQ519QSGCXE65KVRPC2HB
  books  5 rows  1 batches → .portara/books.ndjson  cursor timestamp "2026-04-18T08:15:00Z"
  total  5 rows  1 batches in 41ms  cache 0 hits / 1 misses / 1 writes
```

The cursor file now holds the bookmark:

```json
{
  "books": {
    "kind": "timestamp",
    "value": "2026-04-18T08:15:00Z"
  }
}
```

Run the same command again. It resumes from the cursor minus the one-hour overlap, so
it reads one book again and nothing else:

```
✔ connector-example.yml: bookshelf (bookshelf) run 01M9GQQ5CHMB7R26VVGYXR1JQ2
  books  1 rows  1 batches → .portara/books.ndjson  cursor timestamp "2026-04-18T08:15:00Z"
  total  1 rows  1 batches in 41ms  cache 0 hits / 1 misses / 1 writes
```

That book has the same key as before, so loading it with `write: { mode: merge }`
updates the existing row. To finish the job, `portara load connector-example.yml --in
.portara/books.ndjson` writes the rows to the target.

Every command takes `--json` for output a program can read. Exit codes are the same
everywhere: `0` ok, `1` error, `2` wrong usage or file problem, `3` invalid input,
`4` sign-in required.

## 3. The rules a connector must keep

These hold for every connector. A profile on a generic engine gets most of them from
the engine, but you can still break them in your own code.

1. **Compute the key when the row is read, and compute it the same way every time.**
   The idempotency key is set by the source, at extraction. Reading the same data
   twice must give the same keys. Do not put the time of the run, a random value or
   the row's position in the key. Retries and resumed runs depend on this.
2. **Put a cursor on every batch.** A **batch** is one group of rows, here one page.
   Each batch says how far the read has got, even if nobody uses it. A resumed run
   may read some rows again. That is expected, and the keys absorb the repeats.
3. **Fail closed.** When a response or a record is not what you expect, throw an
   error. Never drop a row quietly and never guess.
4. **Test on recorded fixtures.** No test calls the network. At most one live test is
   allowed, and it must be skipped unless an environment variable (such as an API
   token) is set.
5. **Never reuse an engine id.** A plugin cannot replace an engine. If your id is
   already taken by a built-in source, or by another plugin loaded before yours, the
   command stops with an error. A source and a destination may share an id.
6. **Depend on `@portara-io/core` only**, as a peer dependency. One exception: a
   profile also depends on the generic engine it builds on
   (`@portara-io/connector-rest` here). Do not import other connectors. Tests may use
   `@portara-io/testkit`.

Two more that save trouble later:

- **The manifest is the documentation.** Every option has a `description` in
  `configSchema`.
- **Golden files pin the keys.** Changing how a key is computed is a breaking change
  for everyone who already loaded data.

## 4. Other kinds of connector

**A destination.** A destination writes the rows to a table or a file. Its manifest
has `kind: 'destination'`, and its module returns an object with a fixed set of
methods: `diff` and `prepare` (what must be created before writing), `writeBatch`,
`count`, `finish` and `close`. The one hard rule: the write mode `merge` must be a
true upsert on the idempotency key, which means "insert the row, or update it if the
key is already there". `@portara-io/testkit` has a shared suite for destinations too,
`destinationContract`. You list a destination under `destinations` in `portaraPlugin`.
The steps are in [AGENTS.md](../../AGENTS.md), "Variant: add a destination".

**A profile on the file engine.** When the source is a file export (CSV, XLSX, JSON
and others), first check whether YAML alone is enough: the built-in file engines can
find a header by column names and rename and convert fields with a `fieldMap`. If you
need code, a file profile works like the REST profile above. You implement
`FileProfile` from `@portara-io/connector-files` and pass it to `createFileEngine`.
The steps are in [AGENTS.md](../../AGENTS.md), "Variant: a profile on the file
engine", and [file-source-yaml.md](file-source-yaml.md) explains the YAML-only route.

## For AI coding agents

Follow this list in order. It is complete for a source that is a JSON REST API. Use
[`examples/connector-example`](../../examples/connector-example) as the template and
change names, requests and mapping. Do not invent API details: ask for a sample
response if you do not have one.

**Create these files**

- [ ] `package.json`: `"type": "module"`, the marker `"portara": { "plugin": 1 }`,
      `exports` pointing at `./dist/index.js`, `@portara-io/connector-rest` in
      `dependencies`, `@portara-io/core` in `peerDependencies` and in
      `devDependencies` (never in `dependencies`), `@portara-io/testkit`, `vitest`,
      `tsdown`, `typescript` and `@types/node` in `devDependencies`, scripts
      `build: tsdown`, `test: vitest run`, `typecheck: tsc --noEmit`.
- [ ] `tsconfig.json`, `tsdown.config.ts`, `vitest.config.ts`: copy from the example.
- [ ] `src/manifest.ts`: `configSchema` (JSON Schema draft 2020-12,
      `additionalProperties: false`, a `description` on every option,
      `'x-portara': { ask: 'secret' }` on every secret, an `incremental` property if
      the stream is incremental) and `manifest` (`manifestVersion: 1`, a new `id`,
      `kind: 'source'`, `interface: 'api'`, `capabilities`, one complete
      `examples[]` entry).
- [ ] `src/config.ts`: the options as a TypeScript interface, and
      `compileValidator(configSchema)`.
- [ ] `src/profile.ts`: a `RestProfile` with `manifest`, `http()` (the auth strategy)
      and `plan()` (base URL and one `StreamPlan` per stream: `descriptor`,
      `requests`, `records`, `pagination`, `mapRow`, `key`, and for an incremental
      stream `cursorField` and `window`). `mapRow` throws on a record it cannot key.
- [ ] `src/index.ts`: `createRestEngine(profile)` exported as the engine, and
      `export const portaraPlugin: PortaraPlugin = { apiVersion: PLUGIN_API_VERSION, name, version, sources: [engine] }`.
- [ ] `test/fixtures/*.json`: recorded responses with no secret and no personal data.
      Cover two pages, and the request a resume from the first page's cursor sends.
- [ ] `test/helpers.ts`: a fake `fetch` that answers from the fixtures and returns 404
      for anything else, a fixed `now`, and
      `createRestEngine(profile, { fetch, sleep: async () => undefined })`.
- [ ] A pipeline YAML with `plugins: ['<your package>']`, `source.type: <your id>`,
      secrets as `${env.NAME}`, and a `target:`.

**Write these tests**

- [ ] `test/contract.test.ts`: `sourceEngineContract({ describe, it, expect }, () => ({ module, config, expectedStreams, context }))`.
- [ ] `test/golden.test.ts`: `writeSourceToNdjson`, `collectNdjson`, then
      `expectGolden(rows.map((r) => ({ payload: r.payload, key: r.meta.idempotencyKey })), 'test/golden/<stream>.json')`.
      Commit the golden file.
- [ ] `test/read.test.ts`: pagination across two pages; the cursor on each batch; a
      read from a cursor sends the expected request and returns the same key for a
      repeated row; the credential is in the header and not in the URL or the output;
      a bad record and a refused request both reject.
- [ ] `test/plugin.test.ts`: `isPortaraPlugin(portaraPlugin)`, `validateManifest(manifest)`,
      and every `manifest.examples[].config` passes the validator.

**Prove it is done.** Each command must exit `0`. Do not report success before you
have run them and read the output.

```bash
pnpm build
pnpm typecheck
pnpm test
CI=true pnpm test                    # the golden file exists and is committed
portara plugins list --check         # your package: STATUS ok, ENGINES source:<id>
portara connectors list --plugin <your package> --json   # your manifest is in the list
portara validate <pipeline.yml> --json                   # "ok": true
portara extract <pipeline.yml> --out rows.ndjson --cursor-file cursors.json --json   # "ok": true, rows > 0
portara extract <pipeline.yml> --out rows.ndjson --cursor-file cursors.json --json   # again: resumes, no error
```

The two `extract` runs need the real API and its credential, or a stand-in server like
`scripts/mock-server.mjs` in the example. If you have neither, say so plainly and
report the other results.

**Do not**

- reuse an engine id that exists (`rest`, `csv`, `xlsx`, `json`, `flr`, `xml`, `pdf`,
  `postgres`, `mysql`, `ndjson`, or another plugin's id);
- call the network in a test;
- skip or drop a record without an error;
- put a clock value, a random value or a row position in a key;
- write a secret into a fixture, a golden file, a pipeline or a log;
- import another connector package, or list `@portara-io/core` under `dependencies`.
