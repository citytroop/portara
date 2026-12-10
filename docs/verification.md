# What has been proven, and what has not

A passing test suite shows that the code agrees with its own tests. It does not show
that a reader copes with a file produced by somebody else's system. This page lists
what has been run against real data and real infrastructure, and what has only ever
read files that the tests themselves wrote.

If you are about to depend on something in the third table, you may be the first
person to run it on a real file. The last section says how to do that safely.

Every entry was run. Nothing here is inferred from a commit message.

## Proven on real third-party data

| Capability                                                                                    | Evidence                                                                                                                                                                                                               |
| --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rest` engine through a profile (API-key auth, signed requests, pagination, disk cache)       | Read-only against a production third-party API. The whole chain ran: extract, load into MySQL with merge, and a CSV file                                                                                               |
| `rest` engine through a second profile (interactive consent session, a signed token per call) | Against a production aggregator API: consent, a 50-day backfill for several accounts, then a daily sync loaded into MySQL                                                                                              |
| `xlsx` source through a file-engine profile                                                   | A real XLSX export from a third-party system. Every row got a distinct key, and a second run produced identical keys                                                                                                   |
| `llm-classify` step on the Anthropic API                                                      | A first small live run on real rows with a closed taxonomy. Answers were structured and inside the taxonomy. Low-confidence rows were kept and marked `unclassified`. A rerun made no call and wrote an identical file |
| Plugin loading with a real connector package                                                  | The two `rest` profiles above ran as a plugin named under `plugins:`, loaded from a workspace package                                                                                                                  |

The profiles used for these runs are private connector packages. They are not part of
this repository. The generic engines they are built on are.

Not yet proven for `llm-classify`: the default model on a few hundred rows, the price
table behind the cost estimate, and the refusal fallback. The wording of the prompt and
the configurable `flags` option changed and have run only against recorded
answers since.

## Proven on real infrastructure, with made-up data

Real databases in throwaway containers, or a database you point the proof script at.

| Capability                               | Evidence                                                                                                                                                                                                                                                               |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `postgres` destination                   | `scripts/verify-m5.sh` end to end against `postgres:16`                                                                                                                                                                                                                |
| `mysql` destination                      | The shared destination test suite against `mysql:8`. Not covered by a proof script                                                                                                                                                                                     |
| `postgres` and `mysql` sources           | The shared source test suite and golden files against `postgres:16` and `mysql:8`. `scripts/verify-m5.75.sh` end to end on Postgres: 100,000 rows, an overlapping rerun with identical keys, and a table with no primary key. Not yet pointed at a production database |
| `csv`, `xlsx`, `json` sources            | `scripts/verify-m2.sh`                                                                                                                                                                                                                                                 |
| Transform engine                         | `scripts/verify-m4.sh`: byte-identical output across runs, a bad row routed to the failed file. A gated million-row scale test                                                                                                                                         |
| `ndjson`, `csv`, `json` destinations     | The shared destination test suite and `scripts/verify-m5.sh` (two replace runs, byte-identical)                                                                                                                                                                        |
| `portara draft` and `portara introspect` | `scripts/verify-m3.sh`, which also checks that no sample value reaches any output                                                                                                                                                                                      |

## Proven on test-built files only

These readers have never read a file produced by the system they are meant to read.
They pass their tests, but the tests use files the test code wrote, so the files agree
with the reader's assumptions by construction.

| Capability                              | What is unproven                                                                                                                                                                                                                                    | Risk                                                           |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `pdf` source (text-table PDFs)          | Real PDFs differ in fonts, in spacing, and in how a generator splits a line into pieces of text. The reader rejects a row whose text overlaps the next column by more than 1pt. That assumption is the one most likely to be wrong on a real file   | Highest. Treat the first real PDF as an experiment             |
| `flr` source (fixed-length records)     | Column positions are counted in UTF-16 units while the manifest says characters, so a file with non-ASCII text may be read at the wrong offsets. A mistyped `include.equals` skips every row and shows up only as a `rows.skipped` count            | Medium                                                         |
| `xml` source                            | Only the shapes the tests build. One rule is worth knowing: a file whose record parent has child elements but no record element fails the run. An export with a header element and zero records on a quiet day will fail instead of loading nothing | Medium                                                         |
| Plugin loading from a published package | No package has been installed from the npm registry or from a tarball and then loaded. No plugin that bundles its own copy of `@portara-io/core` has been run                                                                                       | Low. Resolution follows the same `node_modules` walk Node uses |

## The proof scripts

Each one is a shell script that drives the built CLI through `--json` output and exit
codes only. It uses no test framework and no internal imports, so it shows that an
outside caller can use the engines.

| Script                      | What it proves                                                                                                                                                                                                | Needs                                                                              |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `scripts/verify-m2.sh`      | The file engine driven from a plain shell                                                                                                                                                                     | A built tree                                                                       |
| `scripts/verify-m2.5.sh`    | The `flr`, `xml` and `pdf` formats and the field map                                                                                                                                                          | A built tree, git history                                                          |
| `scripts/verify-m3.sh`      | `draft` and `introspect` from a sample CSV, with and without a field map, and a local test API                                                                                                                | `pnpm`, `curl`                                                                     |
| `scripts/verify-m4.sh`      | Transform is a pure function of its input: identical twice, a bad row goes to the failed file                                                                                                                 | `pnpm`. No network                                                                 |
| `scripts/verify-m5.sh`      | `extract`, `transform`, `load` with no run manager: a stable overlapping merge, a duplicate-key append rejected row by row, a dry run that changes nothing                                                    | Docker able to run `postgres:16`, or `PORTARA_VERIFY_PG_URL` and the `psql` client |
| `scripts/verify-m5.75.sh`   | The Postgres source engine at 100,000 rows                                                                                                                                                                    | As above                                                                           |
| `scripts/verify-m7a.sh`     | `llm-classify` with recorded answers: a rerun makes no call, bad answers are marked `unclassified`, a forbidden `send` field exits `3`, a missing key exits `4`                                               | `pnpm`. No key, no network                                                         |
| `scripts/verify-plugins.sh` | Plugin loading through the test plugin: `validate`, `extract`, `load`, `plugins list --check`; `connectors list` shows plugin engines only when asked; a missing package and a reused engine id both exit `3` | `pnpm`. No network                                                                 |

## If you are the first to run an unproven path

1. Start with one real file and `onError: reject`. A row the reader cannot parse then
   goes to the rejects file instead of stopping the run. The rejects file is readable
   by its owner only, under `.portara/rejects/<runId>/`.
2. Run `portara detect <file>` first. It proposes a source block from the file's
   structure and prints no cell values, so its output is safe to paste into an issue.
3. Extract to NDJSON with `--out` and read the result before you load it anywhere.
   Check the row count against what you expect, and check that the keys are distinct.
4. Run it twice. The same file must give the same keys both times. That is what makes
   a retry safe, and it is the first thing to break when a reader is guessing.

If you prove one of these on a real file, please open an issue or a pull request that
updates this page. It is the most useful contribution to the project that is not code.
