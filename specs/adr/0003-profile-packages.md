# ADR-0003: Profile packages depend on the generic engine they specialize

Date: 2026-09-24 · Status: accepted

## Context

The original design describes a profile package for one domain as adding a
provider profile "on top of" the generic `connector-rest` engine: the same HTTP
client, auth strategies, pagination, rate limiter and response cache, specialized
with a provider's request shapes, auth mode and canonical mapping. The first
profiles, built for a private use, live in a private connector plugin;
`examples/connector-example` is the public reference. AGENTS.md's
rule 10 as written in M0 ("No engine imports another engine") does not
distinguish a profile package — built to extract one provider on top of the
generic engine — from a peer engine built to extract an unrelated source
(`connector-files`, a future `connector-postgres`). Read literally, the rule
would force a profile package to reimplement the REST client rather than
reuse it, which is the opposite of what the design asks for and a second copy of
auth/pagination/rate-limit/cache bugs to fix and keep in sync.

## Decision

A *profile* package may depend on the generic engine it specializes, through
that engine's own public extension point — `createRestEngine(profile: RestProfile<C>)`,
exported by `@portara-io/connector-rest` — rather than reimplementing the HTTP
plumbing. The `bookshelf` engine of `examples/connector-example` is
`createRestEngine(bookshelfProfile)`: it supplies request planning, response
mapping and the key strategy; `connector-rest` supplies the HTTP client,
auth strategies, pagination, rate limiter, disk cache and NDJSON batching.

One package may hold several profiles: the first profile package, a private
connector plugin, ships more than one. They share code through
`@portara-io/connector-rest` and the package's own shared folders (a canonical
model with its deterministic domain key strategy and amount formatting, and
helpers such as a redirect listener) — never by importing each other's profile
directories.

### The profile surface

These exports of `@portara-io/connector-rest` are what a profile is built from, and
they are the API this ADR makes public:

- `createRestEngine(profile, deps?)` and `defaultRestDeps` — the engine factory
  and its default runtime dependencies (`fetch`, `sleep`, `readFile`, `random`).
- `RestProfile` and the plan types `ReadPlan`, `StreamPlan`, `RequestPlan`,
  `RowPair`, `WindowSpec` — how a profile declares its streams, requests,
  mapping, key strategy and incremental window.
- `HttpClient` (with `RestRuntime`'s `http`/`cache`/`limiter`) — the cached,
  budgeted, retrying request path.
- `authStrategy` — the declarative auth strategies; `SessionStore`,
  `sessionStatus`, `requireSession` and `sessionBearerStrategy` — the
  interactive-consent session and its transparent token refresh.
- `renderRequest`, `extractRecords`, `jsonPath` — request templating and record
  extraction; `parseDuration` — duration strings.
- The error classes (`ConfigError`, `ExtractionError`, `PaginationError`,
  `HttpError`, `AuthRequiredError`, `BudgetExhaustedError`, `ReplayMissError`).

A change to any of them — signature, behaviour or error shape — is a breaking
change for every profile package, and is reviewed against the profile packages
built on it before it ships. Anything else `connector-rest` exports is internal to it.

### The file profile surface (M2)

`@portara-io/connector-files` exposes the same kind of extension point, and these
exports are its public profile API, reviewed against the file profiles built on
it (the first is a statement-export file profile in a private connector plugin)
before they change:

- `createFileEngine(profile, deps?)` and `defaultFileDeps` — the engine factory
  and its injectable side effects (`cwd`, `glob`).
- `FileProfile`, `FileReadPlan`, `FileStreamPlan`, `FormatSpec`, `HeaderSpec`,
  `RawRecord`, `FileRef` and `genericStreamPlan` — how a profile declares its
  stream, format, header location, field typing, `mapRow` and key strategy.
- `FileReader`, the readers (`csvRows`, `xlsxRows`, `jsonRecords`,
  `tabularRecords`), `applyFields`, the decimal and date helpers
  (`decimalFromNumber`, `negateDecimal`, `parseDecimalText`, `compilePattern`,
  `parseDate`, `excelSerialToIso`), `Watermark`, `resolveFiles`, `detectFileConfig`.
- The error classes (`FileAccessError`, `FileParseError`, `RejectLimitError`,
  `ConfigError`).

### The field map and the generic plan (M2.5)

Also public API of `@portara-io/connector-files`, for profile packages:

- `compileFieldMap`, the types `FieldMap`, `Expression`, `Scalar`, `MapRow`, and the
  schema pieces `fieldMapDefs` / `fieldMapProperty` (a config schema that uses the
  property must carry the defs under `$defs`).
- `genericPlan(format, config, ctx)` and `GenericFormat`: the plan a generic engine
  builds, validated against that engine's schema. A profile starts from it and
  replaces what it owns. The first profile built this way maps a statement export
  in YAML and adds a deterministic domain key strategy; it lives in a private
  connector plugin.
- `isParseFailure`, the format readers `flrRecords`, `xmlRecords`, `pdfRecords`,
  `pdfPages`, and the PDF layout types.

The dependency rule is unchanged: a profile depends on the generic engine it
specializes, never the reverse. `connector-files` contains no domain concept; a
deterministic domain key strategy reaches YAML through the profile that owns it, not
through a key registry in the generic engine.

`KeyComputer` and `KeyStrategy` live in `@portara-io/core` since M2; `connector-rest`
re-exports them, so REST profiles keep importing them from where they did.

Peer engines that are not specializing one another — `connector-rest` and
`connector-files`, or two unrelated profiles — still never import each other.
A profile package may depend on both generic engines, as the first one does, and
on neither's internals.
The dependency this ADR permits is strictly "a profile depends on the generic
engine it profiles," never the reverse and never sideways between peers.

## Consequences

- AGENTS.md rule 10 is reworded: "Engines depend on `@portara-io/core` only (and
  `@portara-io/testkit` for tests). Peer engines never import each other. A
  *profile* package may depend on the generic engine it specializes (this ADR)."
- `RestProfile<C>` (request planning, response mapping, key strategy) becomes
  a public API of `connector-rest`, versioned and tested like any other
  export — a breaking change to it is a breaking change to every profile
  built on it.
- A profile is exercised by the same `sourceEngineContract` suite as any other
  engine: the generic engine's correctness (batching, cursors, retries) is
  proven once and inherited, and the suite still catches anything the profile
  itself changes about the output shape (keys, streams, manifest).
- `connector-rest` gains one more constituency to keep stable: a change to
  `RestProfile`, `RequestPlan`, `StreamPlan`, `RestRuntime` or the
  session/cache internals a profile relies on must be reviewed against
  the profile packages built on it, not only `connector-rest`'s own tests.
