# AGENTS.md — working with Portara

Instructions for AI agents (and humans). There are two kinds of reader:

- **You are building a connector or a pipeline in your own project**, against the
  `@portara-io/*` packages. Read "What Portara is", "The contract in eleven lines" and
  "Building in your own project", then follow
  [docs/guides/building-a-connector.md](docs/guides/building-a-connector.md). To write a
  pipeline YAML for a file, follow [docs/guides/file-source-yaml.md](docs/guides/file-source-yaml.md).
- **You are contributing to this repository.** Read all of it.

The contract is written down in [specs/](specs/): the engine contract, the file formats and
the decision records (ADRs). This file is the operational recipe. When they disagree, the
specs win.

## What Portara is

A TypeScript data migration **and** sync engine delivered as **autonomous engines**
(source API engine, source file engine, config-build engine, transform engine, load
engine) chained through NDJSON files by an external orchestrator calling the CLI, or
bound in-process by the optional run state machine (the **binder**). Every engine
reads a YAML config, does one job, and emits machine-readable output against the
**contract in `@portara-io/core`**. Engines are built and tested standalone.

## Repository map

| Path                     | Package                   | Role                                                                                                          |
| ------------------------ | ------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `packages/core`          | `@portara-io/core`           | **The contract**: types, JSON Schemas, idempotency keys, NDJSON sink/reader, pipeline loader. Zero native deps |
| `packages/testkit`       | `@portara-io/testkit`        | Shared source-engine contract suite, in-memory fixture engine, golden-file helper                             |
| `packages/state-sqlite`  | `@portara-io/state-sqlite`   | `.portara/state.db` (skeleton in M0; full schema with the optional binder, M6)                                                       |
| `packages/connector-*`   | `@portara-io/connector-*`    | Engines. `connector-rest` (generic REST, M1); `connector-files` (CSV, XLSX, JSON/NDJSON, fixed-length (`flr`), XML and text-table PDF, with a field spec, header by column names, a `fieldMap`, inference, file-watermark cursor and `portara detect`, M2 + M2.5); `connector-files` also hosts the file destinations `ndjson`, `csv` and `json` (M5) |
| `packages/transform`     | `@portara-io/transform`      | Transform engine (M4): Tier-1 DSL (map/filter/derive/lookup/rules), Tier-2 scripts, and the `llm-classify` step (M7a); NDJSON in → clean + failed NDJSON out. Depends on core and `@portara-io/llm` |
| `packages/llm`           | `@portara-io/llm`            | M7a: the only code that talks to a model API: the Anthropic provider (structured output, prompt cache, refusal fallback), the answer cache under `<work-dir>/llm-cache/`, the cost ledger, the taxonomy and a fixture provider (`PORTARA_LLM_FIXTURE`). Used by the `llm-classify` transform step. Depends on core only |
| `packages/load`          | `@portara-io/load`           | Load engine (M5): the two-pass loop (plan the effective schema, then write), batch bisection, failed stream, `maxRowErrors` abort. Depends on core only |
| `packages/connector-sql` | `@portara-io/connector-sql`  | Destinations `postgres` and `mysql` (Kysely): managed DDL, `diff`/`--dry-run`, true upserts. Also the `postgres`/`mysql` **source** engines (M5.75, ADR-0005): a table or query, read-only `REPEATABLE READ` snapshot, keyset cursors, natural key over the primary key or a content hash. Depends on core only |
| `packages/config-build`  | `@portara-io/config-build`   | The interview behind `portara draft` and the profiler behind `portara introspect`; depends on core only        |
| `examples/connector-example` | `@portara-io/connector-example` | The public reference connector (private package, never published): a plugin for a fictional REST API, built as a profile on `connector-rest`, with recorded fixtures, contract and golden tests. [docs/guides/building-a-connector.md](docs/guides/building-a-connector.md) walks through it |
| `packages/plugin-fixture` | `@portara-io/plugin-fixture` | Private test plugin (never published): exports `portaraPlugin` with testkit's `fixture`/`fixture-auth` sources and an in-memory `memory` destination, plus the `package.json` marker. A devDependency of the root and `apps/cli`, so `examples/plugin-fixture.yml` and CLI tests can name it |
| `apps/cli`               | `@portara-io/cli`            | The `portara` binary. Registers the built-in engines in `src/registry.ts`; loads plugin packages in `src/plugins/` (resolve, load, marker scan) |
| `specs/`                 | —                         | Prose contract, NDJSON + staging formats, run state machine, ADRs                                             |
| `packages/core/schemas/` | published with `core`     | `pipeline`, `connector-manifest`, `row-envelope`, `ndjson-record`, `cursor`, `source-profile` JSON Schemas (draft 2020-12) |
| `examples/`              | —                         | Runnable pipeline YAMLs                                                                                       |

## The contract in eleven lines

1. `RowEnvelope { payload, meta }`; `meta.idempotencyKey` is computed **by the source engine at extraction** — declared natural key (`naturalKey`), a deterministic strategy of the connector's own, or `contentHashKey` (sha256 of canonical JSON + streamId, with an occurrence counter for exact repeats). Never deferred to the binder. The occurrence counter is scoped to a cursor-stable partition (records sharing one cursor value), so a resume must re-read whole partitions — see `specs/engine-contract.md`. When a file source has a `fieldMap`, the key is computed over the mapped record.
2. `meta` also carries `sourceId`, `streamId`, `runId`, `batchId`, a strictly increasing `ordinal`, `extractedAt` (ISO-8601) and optional `raw`.
3. `discover(): StreamDescriptor[]` — `name`, optional `schema`/`keyFields`/`cursorField`, `supportsIncremental`.
4. `read(stream, cursor?): AsyncIterable<SourceBatch>`; **every batch carries a `cursor`** (`none|timestamp|keyset|token|file-watermark|custom`) even if the caller ignores it. Resume re-reads an overlap; the key absorbs duplicates (at-least-once + idempotent writes).
5. An engine package exports `SourceEngineModule = { manifest, create(config, ctx) }`. `ctx: EngineContext` gives `runId`, `sourceId`, `workDir` (`.portara/`), `now()`, `logger`.
6. The `manifest: ConnectorManifest` is static and validates against `connector-manifest.schema.json`: `configSchema` (JSON Schema of the engine's YAML), `capabilities`, `strategies` catalogs (`auth`, `pagination`, …), `examples`. It drives `portara validate`, the `portara draft` interview and generated docs.
7. Debug/staging output is **NDJSON** (`specs/ndjson-format.md`): `header`, `row`×n, `batch`, …, `end`. `writeSourceToNdjson()` is the `--out` path; `collectNdjson()` reads it back and detects truncation.
8. Every CLI command supports `--json` and the exit codes `0 ok · 1 error · 2 usage/io · 3 invalid input · 4 auth required`.
9. Poison rows never halt a batch: transforms return `{ ok, failed }` with `errorClass: retryable|terminal`. Steps live in `@portara-io/transform`; the transform never re-keys (key and `meta` are untouched, and a script that changes them fails the run). The `llm-classify` step calls a model and marks, never drops, the rows it cannot place: they stay in the clean stream with `categoryMethod: unclassified` and `needs-review` (ADR-0006).
10. Destinations implement `DestinationConnector`; `merge` is a true upsert; `prepare` executes exactly `diff().statements`. `portara load` is the third autonomous command (`extract → transform → load`), source-agnostic, writing rejected rows to a failed stream.
11. Engines depend on `@portara-io/core` only (and `@portara-io/testkit` for tests); the transform engine also depends on `@portara-io/llm`, the one package that talks to a model API. Peer engines never import each other. A *profile* package may depend on the generic engine it specializes (ADR-0003). The CLI loads engines that are not built in from plugin packages a pipeline names under `plugins:` (or `--plugin`), by package name or `./` path; a plugin never overrides an engine id (ADR-0007, "Plugins" in `specs/engine-contract.md`). n8n is an external caller only — never a dependency.

## Building in your own project

A connector does not have to live in this repository. The normal home for a new
connector is your own package, loaded as a plugin.

- **The packages are not on npm yet.** Until they are, work inside a clone of this
  repository and start from `examples/connector-example`. Everything below describes the
  arrangement after publication.
- **Dependencies.** `@portara-io/core` is a `peerDependency` (and a `devDependency`), never
  a regular dependency: the plugin must share the CLI's copy. Add `@portara-io/testkit`
  as a `devDependency` for the contract suites. A profile adds the generic engine it
  specializes, `@portara-io/connector-rest` or `@portara-io/connector-files`, as a regular
  dependency. Add `@portara-io/cli` as a `devDependency` to get the `portara` command;
  run it as `npx portara` inside your project. Outside a project use
  `npx @portara-io/cli`, because the unscoped npm name `portara` belongs to an unrelated
  package.
- **The recipe below still applies**, with three differences: your package sits where
  you like (not under `packages/`), dependencies are version ranges (not
  `workspace:*`), and step 7 is always the plugin route.
- **Prove it** with your own build and tests, then:

  ```bash
  npx portara plugins list --check                         # found by its marker, loads, lists its engines
  npx portara connectors list --plugin <your-package> --json   # your manifest appears
  npx portara validate <pipeline.yml> --json               # a pipeline that names the plugin under plugins:
  npx portara extract <pipeline.yml> --out rows.ndjson --json
  ```

- **What you may rely on.** The types and helpers exported by `@portara-io/core`, the
  JSON Schemas it ships, the contract suites in `@portara-io/testkit`, the documented
  exports of the generic engines, every command's `--json` output and the exit codes.
  Fields are added, never renamed or removed. Do not import from a package's `dist/`
  internals.

## Recipe: add a source engine

Create `packages/connector-<name>/` (npm `@portara-io/connector-<name>`). Copy the scaffolding of `packages/testkit` (`package.json`, `tsconfig.json`, `tsdown.config.ts`, `vitest.config.ts`).

1. **`package.json`** — `dependencies: { "@portara-io/core": "workspace:*" }` plus your parsing/HTTP libs; `devDependencies: { "@portara-io/testkit": "workspace:*", vitest, tsdown, typescript, @types/node }`; scripts `build: tsdown`, `test: vitest run`, `typecheck: tsc --noEmit`.
2. **`src/manifest.ts`** — `export const manifest: ConnectorManifest = { manifestVersion: 1, id: '<name>', kind: 'source', displayName, version, configSchema, capabilities, strategies?, examples }`. Put every user-facing option in `configSchema` with `description`s; enumerate strategies with their `paramsSchema`. Provide at least one complete `examples[]` entry — agents and docs start from it. Set `interface` (`file` | `api`) and, for a profile, `domain`; put `x-portara: { ask: secret | column | columns }` on secrets and column-name fields so `portara draft` asks them well.
3. **`src/engine.ts`** — a class implementing `SourceEngine`:
   - `discover()` returns your streams.
   - `read()` yields `SourceBatch`es: `batchId = newBatchId()`, `seq` from 0, `rows` with full `meta`, and a `cursor` per batch. Compute keys with `naturalKey` / `contentHashKey` from `@portara-io/core` (or your deterministic domain strategy). Take `runId`/`sourceId`/`now()` from `ctx`.
   - Cache raw responses/files under `ctx.workDir` when re-fetching is expensive or rate-limited: raw HTTP responses go to `cache/<sourceId>/<requestKey>.json` with a shared `cache/<sourceId>/budget.json` daily-call ledger; an interactive credential/consent session goes to `auth/<sourceId>.json` (mode `0600`) — see `specs/staging-format.md`.
   - An engine with an interactive credential/consent step also exports `auth: AuthFlow` (`run`/`status`); a missing or expired session fails closed with `AuthRequiredError` before any HTTP call — see "Auth flow" in `specs/engine-contract.md`.
   - Classify failures; never swallow a row silently.
4. **`src/index.ts`** — `export const <name>Engine: SourceEngineModule<Config> = { manifest, create: (config, ctx) => new Engine(config, ctx) }`.
5. **`test/contract.test.ts`** — run the shared suite against recorded fixtures (no network in tests):

   ```ts
   import { describe, expect, it } from 'vitest'
   import { sourceEngineContract } from '@portara-io/testkit'
   import { <name>Engine } from '../src/index.js'

   sourceEngineContract({ describe, it, expect }, () => ({ module: <name>Engine, config: fixtureConfig }))
   ```

6. **`test/golden.test.ts`** — extract a fixture through `writeSourceToNdjson`, `collectNdjson` it, and `expectGolden(rows, 'test/golden/<fixture>.json')` (refresh with `UPDATE_GOLDEN=1`). Golden files pin the row shape and the keys; a key change is a breaking change.
7. **Make it loadable.** Export the module from a plugin package: `export const portaraPlugin: PortaraPlugin = { apiVersion: PLUGIN_API_VERSION, name, version, sources: [<name>Engine] }`, the marker `"portara": { "plugin": 1 }` in `package.json`, and `@portara-io/core` as a `peerDependency` (plus a `devDependency`), never a regular dependency — `packages/plugin-fixture` and `examples/connector-example/src/index.ts` are the references; a pipeline then names the package under `plugins:`. Or, if the engine ships with the tool, add it to `apps/cli/src/registry.ts`. Either way `portara connectors list` (with `--plugin <package>` for a plugin), `portara extract <pipeline.yml> --out …` and (when the engine exports `auth`) `portara auth <pipeline.yml>` can drive it. An engine id must not repeat one already registered for the same kind: plugins never override.
8. **Document** the YAML in the manifest, not in prose; add an `examples/<name>.yml`. For a file source, `docs/guides/file-source-yaml.md` is how an agent writes that YAML by hand.

Verify before you claim done:

```bash
pnpm build && pnpm typecheck && pnpm lint && pnpm format:check && pnpm test
CI=true pnpm test                                    # what CI runs; a test must not read the ambient CI
node apps/cli/dist/bin.js connectors list --json     # your manifest appears (add --plugin <package> for a plugin)
node apps/cli/dist/bin.js plugins list --check       # a plugin package: found by its marker, loads, lists its engines
node apps/cli/dist/bin.js detect <sample-file>       # file engines (csv, xlsx, json, flr, xml, pdf): a proposed source block, no sample values
node apps/cli/dist/bin.js draft <sample> --type <name> --json   # your engine's questions (add --plugin <package> for a plugin)
node apps/cli/dist/bin.js transform --help                   # the transform command (M4)
node apps/cli/dist/bin.js load --help                        # the load command (M5)
bash scripts/verify-m5.sh                                    # binder-free extract -> transform -> load proof (docker postgres:16, or PORTARA_VERIFY_PG_URL)
bash scripts/verify-m5.75.sh                                 # postgres SOURCE end to end: 100k rows, overlapping keyset rerun, no-PK content hash (same postgres options)
bash scripts/verify-m7a.sh                                   # llm-classify with the fixture provider (PORTARA_LLM_FIXTURE): zero calls on rerun, bad answers marked unclassified, no key/network needed
bash scripts/verify-plugins.sh                               # plugin loading: validate/extract/load through @portara-io/plugin-fixture, missing package and duplicate id exit 3, transform ignores plugins:
pnpm pack:check                                              # every publishable package ships dist, README, LICENSE and NOTICE, and no source, tests or secrets (needs a build)
bash scripts/pack-all.sh                                     # packs every publishable package into dist-packs/; a private plugins repository builds against these tarballs, so keep it working until the packages are on npm
```

### Variant: a profile on the REST engine

When the source is a JSON REST API, prefer specializing `@portara-io/connector-rest` over writing a new engine from scratch: implement `RestProfile<C>` (request planning, response mapping, key strategy) and export `createRestEngine(profile)` as your `SourceEngine` — `connector-rest`'s own HTTP client, auth strategies, pagination, rate limiter, disk cache and NDJSON batching come for free. `examples/connector-example/` is the reference. One package may hold several profiles; they share code only through the generic engine and the package's own shared folders, never by importing each other. This is the one case where an engine package may depend on another (ADR-0003): a profile depends on the generic engine it specializes, never the reverse and never sideways between peers.

### Variant: a profile on the file engine

When the source is a file export (CSV, XLSX, JSON/NDJSON), specialize `@portara-io/connector-files`: implement `FileProfile<C>` — `plan()` returns `FileStreamPlan`s with a `format`, an optional `header` location by required column names, `fields` typing, a `mapRow` and a key strategy — and export `createFileEngine(profile)`. The XLSX/CSV readers, header rules, field typing, watermark cursor, rejects and stats come for free. The same ADR-0003 rule applies: a profile depends on the generic engine it specializes, never sideways.

Before writing a file profile in code, check whether YAML is enough: the generic engines take `options.header` and a `fieldMap`. A code profile is for what the map's closed operation list cannot express, such as parsing a free-text column into several fields, or a key strategy of its own. A profile that needs the generic reading plan calls `genericPlan(format, config, ctx)` and replaces the descriptor, `mapRow` and key.

### Variant: add a destination

A destination records the clean stream in a medium (`packages/connector-sql` and the file destinations in `packages/connector-files` are the references). Put it in a package that depends on `@portara-io/core` only.

1. **Manifest** — `kind: 'destination'`, `interface: 'api'` or `'file'`, `configSchema` for the `target:` block's own options (`connection`/`table`, or `path`), `capabilities` with `writeModes`, `merge` and `managedDdl`, and one complete `examples[]` entry. Put `x-portara: { ask: secret }` on a DSN.
2. **Module** — export `DestinationEngineModule<Config> = { manifest, create(config, ctx) }` where `create` returns a `DestinationConnector`: `diff` and `prepare` (disposition-aware; `prepare` executes exactly `diff().statements`, index creation included), `writeBatch` (`merge` is a true upsert on `_portara_key` or the declared keys; throw `DestinationWriteError` with `scope: 'row'` for a row the medium refuses, so the loop bisects it; classify FK violations `retryable`), `count`, `finish('commit' | 'rollback')` and `close`. Throw `DestinationConfigError` for an unusable target configuration.
3. **Make it loadable**, as in step 7 of the source recipe: list it in `destinations` of a plugin's `portaraPlugin`, or, if it ships with the tool, add it to the `destinations` list in `apps/cli/src/registry.ts`, so `portara load`, `portara validate` and `portara connectors list` see it.
4. **Test** — run the shared suite from `@portara-io/testkit`; the factory is async and returns a fresh subject (clean target) per `it` (a SQL destination runs it against a real database through testcontainers, auto-skipped loudly when Docker is absent):

   ```ts
   import { destinationContract } from '@portara-io/testkit'
   import { describe, expect, it } from 'vitest'

   destinationContract({ describe, it, expect }, async () => {
     const path = freshTmpPath('out.ndjson')
     return {
       create: async () => myDestination.create({ path }, ctx), // DestinationConnector on an absent target
       fetchAll: async () => readBack(path), // every recorded flat row, any order
       stream: 't',
       typed: false, // true when the target enforces column types / widening diffs (SQL)
       // poisonPayload: { n: 'not-an-int' }, // typed targets: a row the target must reject at row scope
       // writeModes: ['merge', 'replace'], // omit for all three; lacking 'append' skips the append-duplicate test
     }
   })
   ```

   See `packages/connector-files/test/destinations.test.ts` for a complete example.
5. **Document** the YAML in the manifest, add an example pipeline, and add the type to the "Load" chapter of `docs/guides/overview-and-how-to.md`.

## Rules

- **Keys at extraction, cursors per batch.** These two cannot be retrofitted.
- **Deterministic engines.** Reading the same source twice yields the same keys. Retry replays depend on it.
- **Fail closed.** Bad output → exception row or non-zero exit, never a silent skip.
- **Never guess at run time.** A file engine parses only what the YAML says; guessing belongs to `portara detect` and to `docs/guides/file-source-yaml.md`, once, before the YAML is written.
- **Tests use recorded fixtures.** One live test at most, gated on an env var (e.g. an API key), skipped otherwise.
- **Placeholders, not real names.** Tests, fixtures, examples and documents name no real company, bank or service. Use reserved hosts (`api.example.com`), made-up ids and the placeholders `<plugin-package>` and `<plugin-type>`. A test or document about a real connector belongs in that connector's own repository.
- **`--json` output is an API.** Add fields; never rename or remove them.
- **YAML gotcha:** inside `{ }` flow mappings an env reference must be quoted: `{ connection: "${env.PG_URL}" }`. Block style (`connection: ${env.PG_URL}`) needs no quotes. Only `${env.NAME}` is interpolated; there is no logic in YAML.
- **Keep the guide current.** A milestone is not done until [docs/guides/overview-and-how-to.md](docs/guides/overview-and-how-to.md) covers it: follow the "Updating this guide" checklist at its end, and re-run the commands it shows.
- **Licensing.** Apache-2.0 only. Do not copy code from Airbyte connectors (ELv2), n8n (SUL), Estuary (BSL), ingestr (FSL).

## Toolchain

Node ≥ 22.12 (`.nvmrc` = 22.22.2 — run `nvm use`), pnpm 10, TypeScript 5.9 strict NodeNext ESM, tsdown (ESM + `.d.ts`), vitest, eslint 10 + typescript-eslint strict + prettier (shared config in `packages/eslint-prettier`). Tests live in `test/*.test.ts`. Build before testing packages that import other workspace packages (`pnpm build` runs topologically).
