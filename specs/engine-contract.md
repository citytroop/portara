# Engine contract (v1, fixed in M0)

Source of truth for types: [`packages/core/src/types/`](../packages/core/src/types/). This page is the prose.

## RowEnvelope

```
{ payload: object, meta: { idempotencyKey, sourceId, streamId, runId, batchId, ordinal, extractedAt, raw? } }
```

- `idempotencyKey` — non-empty string ≤ 512 chars, **computed by the source engine at extraction**, stable across reruns. Three strategies:
  - `naturalKey(payload, streamId, fields)` — sha256 of `["nk", streamId, [values…]]` (canonical JSON); throws `MissingKeyFieldError` when a field is null/absent.
  - `contentHashKey(payload, streamId, occurrence = 0)` — sha256 of `["ch", streamId, payload(, occurrence)]`. Canonicalization sorts keys recursively, drops `undefined`, encodes `Date` as ISO and `bigint` as a decimal string, maps NaN/±Infinity to null. Identical repeated records get `occurrence` 1, 2, … in source order.
  - **Occurrence scope rule.** The counter is scoped to a *cursor-stable partition*: all identical records that share the same cursor value (same `updated_at`, same record date, same file) are counted together, from 0, in source order. An engine must therefore resume by re-reading a whole partition (the overlap), never from the middle of one, so a resumed read numbers the repeats exactly as the first read did. For non-incremental streams the partition is the whole stream. Token/page cursors (`continuation_key`, offsets) do not define a content partition; an engine using them must derive the partition from the data (e.g. a record date) or declare a natural key. Keys cannot be retrofitted — get this right in the engine.
  - Domain strategies (a connector's own deterministic key strategy, e.g. a native id when the source supplies one, else a scoped content hash with an occurrence counter) live in the engine that owns them. See [Connector key strategies](#connector-key-strategies).
  - A file source with a `fieldMap` computes the key over the **mapped** record: `key.fields` name mapped fields and the content hash covers the mapped payload, so the same data read from two file formats and mapped to one shape, under one stream name, gets the same keys.
- `ordinal` — strictly increasing within a stream for one `read()` call.
- `runId` / `sourceId` — copied from `EngineContext`; `batchId` — the batch the row was emitted in.
- `extractedAt` — ISO-8601 from `ctx.now()` (injectable for deterministic tests).

## StreamDescriptor and SourceBatch

```
StreamDescriptor { name, schema?, keyFields?, cursorField?, supportsIncremental }
SourceBatch      { batchId, seq, streamId, rows: RowEnvelope[], cursor: Cursor }
Cursor           { kind: none|timestamp|keyset|token|file-watermark|custom, value: JSON }
```

- Every batch carries the cursor to resume **after** it. Non-incremental streams emit `{ kind: 'none', value: null }`.
- `read(stream, cursor)` resumes with the engine's overlap policy (re-read the boundary, a time window, N rows). Resumed output must be a subset of a full read and a superset of the rows after the resume point — duplicates are expected and absorbed by the key + merge writes. Exactly-once machinery is out of scope by design.

## File-watermark cursor

`{ kind: 'file-watermark', value: [{ name, size, mtime, hash }, …] }`, sorted by `name`. The value lists every file **fully consumed** so far plus every entry of the incoming cursor; a batch cut in the middle of a file does not list that file, so a resume re-reads it whole (the occurrence-scope rule: the file is the partition). Only `name` + `hash` decide whether a file is skipped; `mtime` is informational. A file whose hash changed is re-read whole and its entry replaced. Two rules keep the cursor trustworthy: a file engine's `read()` **always yields at least one batch**, empty if nothing is new, so a caller that persists `end.cursor` never overwrites a watermark with `none`; and a file with one or more rejected rows is **not** added to the watermark, so the next run re-reads it after the YAML is fixed.

Memory: with content-hash keys the occurrence counter holds one hash per distinct row of the file being read (about 150 MB per million rows); natural keys stream with a flat footprint.

## Engine module

```
SourceEngineModule<Config> { manifest: ConnectorManifest, create(config, ctx): SourceEngine, auth?: AuthFlow }
SourceEngine   { discover(): Promise<StreamDescriptor[]>, read(stream, cursor?): AsyncIterable<SourceBatch>, close?() }
EngineContext  { runId, sourceId, workDir, now(), logger }
```

`config` is the engine's own YAML block, validated by the caller against `manifest.configSchema` before `create()`.

## Rejects (file engines)

With `onError: reject` a file engine writes unparseable rows to `<workDir>/rejects/<runId>/<streamId>.ndjson` (`{ file, row, column?, reason, raw }` per line), counts them in `stats()`, and fails with `RejectLimitError` past `maxRejects`; with `onError: fail` (the default) the first one raises `FileParseError`. Structural failures (an unclosed quote, a workbook that is not a zip) are always `FileParseError`. A `fieldMap` failure (a lookup without an entry, an unknown sign indicator, a null `required` value) is a row failure like a typing failure. The CLI maps `FileAccessError` to exit `2` (`io`) and `FileParseError`/`RejectLimitError` to exit `1` (`extraction`).

## Auth flow

```
AuthFlow<C>  { run(config, ctx, io, opts): Promise<AuthStatus>, status(config, ctx): Promise<AuthStatus> }
AuthIo       { print(line), prompt(question): Promise<string>, open?(url): Promise<void> }
AuthStatus   { state: valid|expiring|expired|missing|not-required, validUntil?, instructions?, detail? }
```

- `run(config, ctx, io, { listen, port? })` drives the interactive step — prompts and progress on `io` (the CLI puts these on stderr so `--json` keeps stdout clean), optionally opening a browser and either listening on `port` for the OAuth redirect or accepting a pasted URL (`listen: false`) — and persists the result; `status(config, ctx)` reports the stored session's state without prompting; it makes no network call, except that an engine that must ask the provider whether a stored session is still valid may make that one read-only status call, and keeps the file's state with `reason: 'unreachable'` when the network is down.
- The session is written to `<workDir>/auth/<sourceId>.json`, mode **0600** (readable only by the running user, since it holds a bearer token): `{ strategy, createdAt, validUntil, data }`, where `data` is strategy-specific (e.g. `accessToken`, `refreshToken`, `accessTokenExpiresAt`) and is never printed by the CLI, in `--json` or otherwise.
- `validUntil` is the outer authorisation window an interactive step re-establishes (for example a consent that lasts 90 days). Within that window, `sessionBearerStrategy` wraps the session and refreshes the shorter-lived access token in `data.accessTokenExpiresAt` transparently — by default 30 seconds before it expires — persisting the refreshed session back to the same file; a refresh request rejected with a 4xx is **not** retried, it fails closed as `AuthRequiredError`.
- A missing session, an expired outer `validUntil`, or a rejected refresh all fail closed **before any HTTP request is made**: `requireSession()` throws `AuthRequiredError` carrying `instructions` (`Run: portara auth <pipeline.yml>`), and the CLI exits `4`.
- Exit code `4` — consent/credentials missing or expired — is distinct from `1` (unexpected error) and `3` (invalid config): the pipeline itself is valid, the account just needs re-authorising.

## Caller folds `incremental` and `key` into the engine config

A pipeline author writes `incremental:` and `key:` once, at the pipeline root, shared vocabulary across every engine (`specs/staging-format.md`'s idempotency-key rules, the overlap window). `sourceEngineConfig(pipeline)` in `@portara-io/core` is what the caller (the CLI, eventually the binder) actually validates against `manifest.configSchema` and passes to `create()`: the pipeline's `source:` block minus `id`/`type`, with the pipeline-root `incremental:` and `key:` blocks folded in as `incremental`/`key` properties of that object. An engine's own `configSchema` therefore declares `incremental`/`key` itself (see `connector-rest`) even though nothing in the pipeline YAML nests them under `source:`. Validation errors at `/incremental/*` or `/key/*` in that folded object are mapped back by the caller to the pipeline's own `/incremental`/`/key` pointers, not `/source/incremental`, so `portara validate --json` points at where the author actually wrote the field.

`incremental.start` (an ISO date or date-time) is the first window start when there is no cursor yet; `portara extract --since <date|Nd>` injects it for the read and ignores the stored cursor for that read, and an engine whose plan declares its own window start makes `--since` exit `2`. A `StreamPlan` may also supply `cursorOf`, letting the profile derive the per-row cursor value instead of reading `cursorField` verbatim; a profile may, for example, use `min(record date, today UTC)`, so a future-dated record never moves the cursor ahead of today.

## Profile packages

A *profile* package specializes a generic engine for one provider by depending on that engine directly — e.g. the `bookshelf` engine of `examples/connector-example` is `createRestEngine(profile)` from `@portara-io/connector-rest`, reusing its HTTP client, auth strategies, pagination, rate limiter and disk cache; a file profile is `createFileEngine(profile)` from `@portara-io/connector-files`, reusing the XLSX reader, header location, field typing, watermark cursor and rejects. See ADR-0003 for the rule this carves out of "no engine imports another engine."

## Plugins

The `portara` CLI loads engines from npm packages a pipeline names under `plugins:` (ADR-0007). An engine compiled into the CLI (`apps/cli/src/registry.ts`) is *built in*; every other engine comes from a plugin.

```
// from @portara-io/core
PLUGIN_API_VERSION = 1
PortaraPlugin { apiVersion: 1, name: string, version: string,
                sources?: SourceEngineModule<unknown>[], destinations?: DestinationEngineModule<unknown>[] }
isPortaraPlugin(value): value is PortaraPlugin   // shape and apiVersion only
```

- **The export.** A plugin is a package whose entry module has the named export `portaraPlugin: PortaraPlugin`. Each element of `sources` / `destinations` is the same `SourceEngineModule` / `DestinationEngineModule` a built-in exports; its manifest must validate against `connector-manifest.schema.json` and its `kind` must match the list it is in. The package may export its engines individually as well.
- **The marker.** `package.json` carries `"portara": { "plugin": 1 }`. Loading does not require it; `portara plugins list` finds installed plugins by it without running their code, and `--all-plugins` loads what that scan finds.
- **Peer dependency.** `@portara-io/core` is a `peerDependency` of a plugin (plus a `devDependency` for building), never a regular dependency, so no second copy is installed where the layout allows the two to share one. In other layouts (a globally installed tool, a plugin folder with its own `node_modules`) a second copy is expected and harmless, because errors are matched by `name` and `code`, never by class. A plugin may depend on the generic engine it specializes (ADR-0003).
- **Error codes, not classes.** An error a plugin's engine throws and the tool must recognise is matched by a stable `code`, never by `instanceof` on a `core` class, because a plugin bundling its own `core` breaks `instanceof`. `DestinationConfigError` carries `code: 'destination-config'` and `DestinationWriteError` `code: 'destination-write'`; `errorCode(err)` from `@portara-io/core` reads it. Engine errors (`AuthRequiredError` and the rest) are matched by `name`.
- **Spec forms.** An entry of `plugins:` (or a `--plugin` value) is either a path starting with `./` or `../`, resolved against the pipeline file's folder (the current folder for `--plugin`), which must contain a `package.json`; or an npm package name (`name` or `@scope/name`; anything else is rejected before the filesystem is touched). An absolute path fails schema validation (`must be a package name or a ./ relative path, not an absolute path`). The list is non-empty with unique entries.
- **Resolution order.** A package name is found by walking `node_modules/<name>/package.json` upward from the pipeline's folder, then upward from the current folder. The entry is chosen as Node's ESM resolver chooses it: `exports["."]` (or `exports` itself when it has no subpath keys) as a string, an array of fallbacks, or a conditions object read recursively in its key order, matching `import`, `node` and `default` and skipping every other condition (`types`, `require`, …); `main` only when `exports` is absent. An `exports` with no match is an error naming the conditions tried, never a fall back to `main`. The entry is loaded with `import()`. The same package named twice (by name and by path, or through a symlink) is one error naming both entries.
- **No override.** Engine ids are unique per kind: a plugin may not register a source id or a destination id already registered for that kind, by a built-in or an earlier plugin. A source and a destination may share an id, as the built-in `csv`, `json`, `postgres` and `mysql` do. Plugins never replace an engine.
- **Failures.** Every spec is processed, so all problems are reported at once; a plugin with any problem adds no engines. Each problem is a `ValidationIssue` `{ path: '/plugins/<index>', keyword: 'plugin', message }` (`path: ''` for the `--plugin` flag), reported before any network or database access, exit `3`. A missing package ends with the hint `install it next to the pipeline: npm install <name>`.
- **Which commands load plugins.** `validate`, `extract`, `auth`, `introspect` and `load` load the pipeline's `plugins:`, every listed package, before resolving `source.type` / `target.type`. `connectors list` and `draft` take `--plugin <name>` (repeatable) and `--all-plugins`. `transform` and `detect` never load plugins: the transform resolves no engine and may run where the source's plugin is not installed.
- **Trust.** A plugin's code runs with the tool's permissions when it is loaded. Nothing sandboxes it. Validating or running a recipe you did not write runs the code of every package or folder its `plugins:` names, `portara validate` included.

## Connector key strategies

A connector may compute `meta.idempotencyKey` with a deterministic key strategy of its own instead of `naturalKey` or `contentHashKey`, when its domain needs one: for example a native reference when the source supplies one, else a content hash scoped to a partition. The strategy lives in the connector that owns it, never in `@portara-io/core` or a generic engine. The rules of [RowEnvelope](#rowenvelope) apply to it unchanged: the key is computed at extraction, reading the same source twice yields the same keys, and an occurrence counter is scoped to a cursor-stable partition, so a resume that re-reads a whole partition numbers repeats exactly as the first read did.

## ConnectorManifest

Validated by `connector-manifest.schema.json`. Fields: `manifestVersion: 1`, `id` (the YAML `type:`), `kind`, `displayName`, `version`, `description?`, `configSchema` (draft 2020-12), `capabilities { incremental, cursorKinds[], declaredSchema, rawResponseCache?, merge?, managedDdl?, checksum? }`, `strategies? { <category>: StrategyDescriptor[] }` where `StrategyDescriptor { id, description, paramsSchema }`, `examples[] { title, config }`.

The manifest is consumed by `portara validate` (M1+ for connector blocks), the M3 config-build interview (questions derived from `configSchema`, strategy enums as choices) and the M8 docs generator.

## The shared contract test

`sourceEngineContract(harness, () => ({ module, config }))` from `@portara-io/testkit` asserts: manifest validity; stream uniqueness; batch shape (`batchId`, increasing `seq`, `streamId`, cursor of a known and declared kind); row schema validity; `meta` consistency with the context; increasing ordinals; **unique keys per stream**; **determinism across two reads**; resume-from-cursor subset/superset rule; `none` cursors for non-incremental streams; and an NDJSON round trip. The in-memory `fixtureEngine` is the reference implementation and passes it; a stub-runner test proves the suite rejects duplicate keys, missing cursors, invalid manifests and wrong run ids.

## Transform engine (M4)

`@portara-io/transform` turns a keyed NDJSON stream (the output of any `extract`) into a clean stream and a failed stream. `portara transform <pipeline.yml> --in <file|-> --out <file|-> [--failed <path>] [--max-row-errors n]` is the standalone command; the optional binder (M6) runs the same steps in-process. The contract:

- **Key and meta are inviolable.** A step may change `payload`; it never changes `meta` (idempotency key, `sourceId`, `streamId`, `runId`, `batchId`, `ordinal`, `extractedAt`, `raw`). A transform never re-keys. Only the `script` step checks this (the built-in steps are safe by construction): the engine snapshots each row's `meta` before a script runs and compares the output, and a `script` that returns a row with different `meta` fails the **run** (a contract error, exit `1`), not just the row.
- **The output is a pure function of the input.** The clean and failed streams carry the *input's* `runId`, `sourceId`, stream descriptor, `startedAt`, `batchId`s, `finishedAt` and cursors, so running the same transform twice over the same input yields byte-identical files. The cursor in `end` is the input's: it is the extraction bookmark, and a transform has no bookmark of its own.
- **Failed stream.** Rows that fail a step are written to a second file in the same `portara-ndjson` format as `{"type":"failed","failure":RowFailure}` records (see [ndjson-format.md](ndjson-format.md)). `RowFailure.row` is the envelope as it stood when the step failed, `stepId` is `<index>:<kind>` (for example `2:lookup`), `errorClass` is `terminal` or `retryable`. The Tier-1 steps only produce `terminal` failures; `retryable` is for scripts and for M7's `llm-classify`.
- **Counting.** For every step, `in = ok + failed + dropped`. Only `filter` and `script` steps may drop a row (a filter drops a row whose expression is falsy; a script drops by not returning it); dropped rows are counted, never failed. Failed rows leave the pipeline at the step that failed them and do not reach later steps. A run that has failed rows still exits `0`.
- **Steps.** The `transforms:` block is a list of single-key steps: `map` (`from`, `cast`, `default`, `expression`; casts `string|integer|number|decimal|boolean|date|datetime`, locale-aware through the core parsers), `filter`, `derive` (expressions see a snapshot of the row as the step received it), `lookup` (inline `table:` or a two-column CSV `file:`; `onMiss: keep|null|fail`; duplicate keys fail compile), `rules` (first match wins; inline or a YAML rules file) and `script` (Tier 2). `@portara-io/transform` exports `transformCatalog`, the machine-readable step catalog; `portara validate` checks the whole `transforms:` block against it, and `llm-classify` is rejected as arriving with M7.
- **Expressions** are sandboxed jexl: the helpers `lower`, `upper`, `trim`, `length`, `number`, `abs`, `contains`, `startsWith`, `endsWith` and `matches` (only the `i` flag), and no access to `__proto__`, `constructor` or `prototype` (rejected at compile time).
- **Scripts.** An ESM module exporting `apply(rows, ctx)`. v1 rule: a script is deterministic (no clock, no randomness, no network); the engine cannot prove it, so reproducibility is the script author's responsibility. `apply` returns `{ ok, failed }`, where every row is one of the input rows (matched by key and ordinal, each used at most once); a row it returns in neither list is dropped. A script that throws fails the run (exit `1`); to fail a single row, return it in `failed`. A script that changes `meta` or the key, invents a row or returns one twice is a contract error and fails the run.
- **`maxRowErrors`** (`exceptions.maxRowErrors`, or `--max-row-errors`, which overrides it). When the number of failed rows **exceeds** it, the run aborts with exit `1`. An aborted run writes **no `end` record** to either file, so both read as interrupted. The failures of the batch that tripped the limit are in the failed file, uncheckpointed (after the last `batch` line, so `collectNdjson` reports them as `pendingFailures`); the clean file ends at the last checkpoint before it. The `--json` report has `aborted: true` and the last durable cursor.

## Transform and destination types

```
TransformStep        { id, apply(rows, ctx): Promise<{ ok: RowEnvelope[], failed: RowFailure[] }> }
RowFailure           { row, stepId, errorClass: retryable|terminal, message, detail? }
WriteDisposition     { mode: append } | { mode: merge, keys: string[] } | { mode: replace }
SchemaDiff           { createTable, addColumns[], alterColumns[], extraColumns[], statements: string[] }
WriteResult          { written: number, failed: RowFailure[] }
DestinationConnector {
  diff(stream, schema, disposition): Promise<SchemaDiff>      // powers --dry-run
  prepare(stream, schema, disposition): Promise<void>          // executes exactly diff().statements
  writeBatch(stream, rows, disposition): Promise<WriteResult>
  count(stream): Promise<number>
  finish?(outcome: 'commit' | 'rollback'): Promise<void>
  checksum?(stream, fields): Promise<string>                   // arrives with M6 reconcile
  close?(): Promise<void>
}
DestinationEngineModule { manifest (kind: 'destination'), create(config, ctx) -> DestinationConnector }
```

`merge` MUST be a true upsert on the idempotency key (or declared keys) — this single rule makes `retry-failed`, resume-with-overlap and rerun-after-crash safe. The `TransformStep` and `RowFailure` types above are what the transform engine implements; the load engine (`portara load`, M5, `@portara-io/load`) drives `DestinationConnector` implementations (`postgres`, `mysql` in `@portara-io/connector-sql`; `ndjson`, `csv`, `json` in `@portara-io/connector-files`); the binder (M6) reuses them in-process. See ADR-0004.

The rules a destination follows (all pinned by `destinationContract` in `@portara-io/testkit`):

- **Disposition-aware plan.** `diff` and `prepare` take the write disposition, because it changes the plan: a `merge` on payload keys against an existing table also needs a unique index on those keys. `SchemaDiff.statements` is the exact DDL, in order, **including index creation** (`[]` for file targets); `prepare` executes exactly `diff().statements`, so `portara load --dry-run` prints what a real load applies. A SQL destination fails closed when it cannot tell which unique indexes exist. `ddl: none` in the pipeline refuses to load when any statement is pending (index-only diffs included); `ddl: managed` widens (never narrows) and never drops a column.
- **`KEY_COLUMN`.** `meta.idempotencyKey` is stored in the column `_portara_key` (exported from `@portara-io/core` as `KEY_COLUMN`) in every destination. A merge without declared `keys` merges on it.
- **Errors.** `DestinationWriteError { scope: 'row' | 'run', errorClass: retryable|terminal, detail? }`: a `row`-scope refusal is bisected by the loop down to the one poison row, which goes to the failed stream (`stepId: "load"`); a `run`-scope error fails the run. `DestinationConfigError` means the target's configuration is unusable (CSV header mismatch, a row with a field outside the effective schema, a MySQL DSN carrying query parameters); the CLI maps it to exit `3`.
- **Foreign keys.** A foreign-key violation is a `retryable` row failure, never a run failure, and there is no toggle that switches FK checks off. The orchestrator loads parents first and reruns the child load with `merge` to sweep the rejected rows.
- **SQL merge.** Within one batch the last row with a given key wins (`written` counts input rows); timestamp strings must carry a zone or offset.
- **Finish protocol.** The loop calls `finish('commit')` on success or `finish('rollback')` on abort or error, exactly once per run. A rollback failure never masks the error that caused it. File destinations materialize merge/replace output at `finish('commit')` by temp file and atomic rename (append writes in place; it does not detect duplicate keys); an aborted `replace` leaves the old data in place.
- **Load report and failed stream.** `portara load --json` reports `rows { read, written, rejected }`, `batches`, the schema diff in `ddl`, and the input's end `cursor` passed through. Rejected rows are written to `--failed` as a failed stream ([ndjson-format.md](ndjson-format.md)).

## Pipeline YAML

Validated by `pipeline.schema.json` (skeleton in M0). The optional top-level `plugins:` key lists the plugin packages the pipeline needs (see [Plugins](#plugins)). Only `${env.NAME}` interpolation; errors are reported as `{ path: <JSON pointer>, message, keyword }` so agents can self-correct. Inside `{ }` flow mappings the reference must be quoted (`"${env.X}"`) because `{` otherwise opens a nested mapping.
