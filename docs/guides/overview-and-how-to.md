# Portara: overview and how-to

A plain-language explanation of what Portara is, what each engine does, and the
commands to run it.

> **Covers milestones M0 to M5, the source SQL engine (M5.75), classification with a model (M7a) and connectors loaded from packages (plugins). Last updated 2026-12-10.**
>
> **Keep this guide current.** At the end of every milestone, update it before the
> milestone is called done. The checklist is in
> [Updating this guide](#updating-this-guide) at the bottom.

## Contents

1. [What Portara is](#1-what-portara-is)
2. [Where things stand](#2-where-things-stand)
3. [The five ideas](#3-the-five-ideas)
4. [The engines](#4-the-engines)
5. [Setup](#5-setup)
6. [The commands](#6-the-commands)
7. [How-to](#7-how-to)
8. [What the output looks like](#8-what-the-output-looks-like)
9. [Rules worth remembering](#9-rules-worth-remembering)
10. [Testing](#10-testing)
11. [Plain words, technical words](#11-plain-words-technical-words)
12. [Where to read more](#12-where-to-read-more)

## 1. What Portara is

Portara moves records from where they are to where you want them, without losing a
record and without creating a duplicate. Records can be orders from an API, rows in a
spreadsheet export, lines in a CSV file, or rows in a Postgres or MySQL table.

It is not one big program. It is a set of small **engines**. Each engine does one
job, is configured by one text file, and can be run on its own from the command
line. Something else decides when to run them: you, a cron job, an automation tool
such as n8n, or later Portara's own run manager.

Today Portara does the whole journey, in three commands: it **reads** from a source and
writes a stamped copy of every record to a file, **transforms** that file into a cleaned
file and a file of records that failed, and **loads** the cleaned file into a database
table or a file, where running it twice cannot create a duplicate. Each command can be
run alone, and a script or scheduler chains them; Portara's own run manager (M6) is
optional.

## 2. Where things stand

| Milestone | What it delivers | Status |
| --- | --- | --- |
| M0 | The rulebook every engine follows, the output file format, the recipe checker, the shared test suite | Done |
| M1 | **Source API engine**: generic REST, plus the first profiles built on it (profiles now ship in a separate plugin) | Done |
| M2 | **Source file engine**: CSV, XLSX and JSON files, `portara detect`, plus the first profile built on it (now in a separate plugin) | Done (2026-09-30) |
| M2.5 | **More file formats and the field map**: fixed-length, XML and PDF tables; a `fieldMap` in the recipe; one profile written in YAML only (now in a separate plugin) | Done (2026-10-05) |
| M3 | **Config-build engine**: `portara draft` asks you questions and writes the recipe for you; `portara introspect` describes a source without copying it | Done (2026-10-07) |
| M4 | **Transform engine**: `portara transform` reshapes, casts, filters and classifies the stamped records, file in, file out; records that fail go to a separate file | Done (2026-10-09) |
| M5 | **Load engine**: `portara load` records the final output in a Postgres or MySQL table or in an NDJSON, CSV or JSON file, safely re-runnable; the first full extract → transform → load, chained by a script | Done (2026-10-13) |
| M5.5 | **A profile with a consent flow** (in a separate plugin), `portara extract --since` for backfills, and the first daily sync script: extract, then load MySQL and a CSV file | Done (2026-10-30) |
| M5.75 | **Source SQL engine**: read a Postgres or MySQL **table** (or a `SELECT`) as a source, paging with a keyset bookmark | Done (2026-11-09): `scripts/verify-m5.75.sh` reads a 100,000-row Postgres table, transforms it and merges it into a second table, then re-reads an overlapping window with identical receipt numbers and no duplicate in the target. Pulled out of M7 on 2026-11-07 (ADR-0005) |
| M7a | **Classification with a model**: the `llm-classify` step of `portara transform` sends only the fields you list to a Claude model, which places each row in a taxonomy you wrote (or proposes one); a row it cannot place is kept and marked `unclassified`, never dropped | Done (2026-11-27): `scripts/verify-m7a.sh` runs a synthesized statement through rules and the step with recorded answers, offline: a rerun makes no model call and writes an identical file, and the seeded bad answers stay in the clean file, marked. Live runs are recorded in [docs/verification.md](../verification.md) |
| Plugins | **Connectors from packages**: a recipe names npm packages under `plugins:` and their engines work like the built-in ones; `--plugin` and `--all-plugins` for `connectors list` and `draft`; `portara plugins list --check`. The profiles for specific sources moved out of the tool into a plugin package | Done (2026-12-10): `scripts/verify-plugins.sh` runs validate, extract and load through a test plugin and checks each failure, offline. Not yet run with a package installed from the npm registry ([ADR-0007](../../specs/adr/0007-plugin-loading.md)) |
| M7b | **MCP server**: Claude Code or Claude Desktop drafts recipes by calling Portara's own commands; Portara holds no prompt and no key for it | Planned (next) |
| M6 | **The run manager (optional)**: chains the three steps itself, resumes after a crash, keeps the hold tray for bad records, retries, reconciles, runs scheduled sync | Planned, moved after M7 on 2026-11-26 (ADR-0006) |
| M8 | Documentation site and public release | Planned |

**What works today**

- Read from a JSON REST API, with paging, rate limits and a disk cache.
- Backfill a date range with `portara extract --since`.
- Read CSV, XLSX, JSON or NDJSON, fixed-length, XML and PDF-table files, with typed columns.
- Read a Postgres or MySQL table, or the result of a `SELECT`, read-only, continuing
  from a keyset bookmark on a column you choose.
- Reshape the record at the source with a `fieldMap`, before the receipt number is computed.
- Look at an unknown file and get a proposed recipe for it.
- Write a recipe by interview: `portara draft` asks what a sample does not settle,
  checks and tries the result.
- Describe a source without copying it: `portara introspect`.
- Continue from where the last run stopped.
- Set bad rows aside instead of stopping, when you ask for that.
- Clean an extracted file with `portara transform`: rename, cast, default, filter,
  look up, classify by rules or run a script. Records that fail a step go to a
  separate file, and the receipt number is never changed.
- Classify the rows the rules left over with a Claude model (`llm-classify`): your
  instructions, your taxonomy or one the model proposes, only the fields you list sent,
  answers cached so a rerun is free, and every row it cannot place kept in the clean
  file marked `unclassified` for you to review.
- Load the clean file with `portara load`: a Postgres or MySQL table (created and
  widened for you, with a `--dry-run` that prints the exact SQL) or an NDJSON, CSV or
  JSON file. Re-running a load with `merge` never duplicates a row, and rows the target
  refuses go to a separate file.
- Run an engine from an npm package or a local folder: name it under `plugins:` in the
  recipe ([7.18](#718-using-a-connector-from-a-package)).
- Run the three commands daily under cron, chained by a script
  ([7.5](#75-run-it-on-a-schedule)).

**What does not exist yet**

- `portara run`: Portara chaining the three commands itself, with state, resume and a
  hold tray (M6, optional). Chain them with a script or a scheduler for now.
- MSSQL, Oracle and MongoDB, as sources or targets; reading several tables from one
  recipe (one recipe per table for now); checking a loaded table against its source.
- An MCP server (`portara mcp`), so an AI assistant can draft recipes by calling
  Portara's commands (M7b). The model that drafts is the assistant's own.
- Built-in scheduling. Use cron or an automation tool for now.

**Honest notes on what is proven**

The full inventory, with every proof script, what it needs and the date each
capability was last confirmed, is in [docs/verification.md](../verification.md). The
notes below are the short version.

- **Fixed-length, XML and PDF** have been run against files built by the tests only.
  PDF is the least proven: real PDFs differ in fonts, spacing and how text is split.
  Read the first real file of each kind with `onError: reject` and check the result
  by hand.
- **Transform** has been run on a made-up statement and on a million generated
  rows, not on a real production export. Its lookups and rules are only as good as the
  tables and conditions you write.
- **Load** has been run end to end against Postgres and against files:
  `scripts/verify-m5.sh` passes both on a throwaway `postgres:16` container and against
  an external database (`PORTARA_VERIFY_PG_URL`). MySQL is covered by tests that start a
  MySQL 8 container, not by the proof script.
- **`llm-classify`** is proven offline against recorded answers
  (`scripts/verify-m7a.sh`). What has been run against the real API is recorded in
  [docs/verification.md](../verification.md). What the model says about
  your own data is only as good as your instructions and taxonomy, which is why a weak
  answer is marked for review rather than trusted.
- **Postgres and MySQL sources** are proven against throwaway `postgres:16` and `mysql:8`
  containers (the shared source test suite and golden files) and end to end by
  `scripts/verify-m5.75.sh` on Postgres, on both the container and the external-database
  path. They have not yet read a production database.
- **Plugin loading** is proven offline by `scripts/verify-plugins.sh` with a test plugin
  linked from this repository. No package has yet been installed from the npm registry
  and loaded.

## 3. The five ideas

Everything in Portara follows from five ideas. The plain word comes first, the
technical word in brackets.

**The recipe** (pipeline YAML). A short text file that says where the data comes
from and how to read it. An engine does only what the recipe says. It never guesses
while running.

**The receipt number** (`idempotencyKey`). Every record is stamped with a number
calculated from the record itself, at the moment it is read. The same record always
gets the same number. If a record arrives twice, because a job was re-run or two
statements overlap, it carries the same number both times, so the destination keeps
one copy. This is what makes it safe to run anything again.

A receipt number comes from one of three places:

- the columns you name as the key, for example an order number;
- a domain rule supplied by a profile;
- the full content of the record, when there is nothing better.

**The bookmark** (`cursor`). After every batch of records the engine notes how far
it has read. The next run starts from the bookmark instead of from the beginning.
For an API the bookmark is a date. For files it is the list of files already read
in full. For a database table it is the last value read from the column you chose to
continue from (the **cursor column**).

**The ledger** (NDJSON file). The output: a text file with one record per line.
After each batch there is a checkpoint line carrying the bookmark. A crash can
damage only the last line being written, and everything above the last checkpoint
is safe.

**Engines and profiles.** An engine knows a kind of source: REST APIs, or files. A
**profile** is a thin layer on top of an engine that knows one specific source, for
example one vendor's export layout. The engine does the reading. The profile supplies
the layout and reshapes each row into a common form.

## 4. The engines

List what is installed at any time with `portara connectors list`. Engines and profiles
that come from a plugin package appear when you add `--plugin <package>`, and a recipe that
uses one names the package under `plugins:` (see [7.18](#718-using-a-connector-from-a-package)).

**Module map.** Every package, what it is, and how proven it is. "Engine" means a
command you run; "profile" means a layer on an engine for one source; "extra" means
scripts and recipes around them.

| Package | Kind | What it does | Recipe type or command | Proven against |
| --- | --- | --- | --- | --- |
| `@portara-io/core` | rulebook | Types, JSON Schemas, receipt-number functions, the ledger reader and writer, the recipe loader | `portara validate` | Everything else depends on it |
| `@portara-io/testkit` | rulebook | The shared test suites every source engine and every destination must pass; a fixture engine | — | Tests |
| `@portara-io/connector-rest` | engine | Reads any JSON REST API: sign-in strategies, paging strategies, rate limit, disk cache | `type: rest`, `portara extract`, `portara auth` | Recorded responses and a local test server |
| `@portara-io/connector-files` | engine | Reads CSV, XLSX, JSON/NDJSON, fixed-length, XML and PDF tables; the `fieldMap`; `detect`. Also the file destinations | `type: csv\|xlsx\|json\|flr\|xml\|pdf`, `portara extract`, `portara detect`; targets `ndjson`, `csv`, `json` | Real CSV, XLSX and JSON files; the three newer formats on test-built files only |
| `@portara-io/config-build` | engine | The interview that writes a recipe and the profiler that describes a source | `portara draft`, `portara introspect` | Recorded responses and the local test server; not yet against a live API |
| `@portara-io/transform` | engine | Cleans a ledger: map, filter, derive, lookup, rules, script, llm-classify; writes a clean file and a failed file | `portara transform` | A made-up statement and a million generated rows; `llm-classify` against recorded answers (live runs: see verification status) |
| `@portara-io/llm` | helper for the transform engine | The only code that talks to the model API: the Anthropic provider, the answer cache, the cost ledger and a fixture provider that replays recorded answers | Used by `llm-classify`; `PORTARA_LLM_FIXTURE` | Recorded answers and `scripts/verify-m7a.sh`; live runs: see verification status |
| `@portara-io/load` | engine | Records a clean file in a target: two passes, batch bisection, failed file | `portara load` | Postgres end to end; MySQL through container tests; files |
| `@portara-io/connector-sql` | engine and destinations | Reads a `postgres` or `mysql` table or query, read-only, with a keyset bookmark; writes to them with managed DDL, dry-run and true upserts | `type: postgres\|mysql` as source or target, `portara extract`, `portara load` | Postgres 16 and MySQL 8 containers; `verify-m5.75.sh` (Postgres source end to end); an external Postgres (load) |
| `@portara-io/state-sqlite` | placeholder | The database the run manager (M6) will keep | — | Skeleton only |
| `@portara-io/plugin-fixture` | test plugin | A private package that exports `portaraPlugin` with a `fixture` source and a `memory` target, for exercising plugin loading | `plugins: ['@portara-io/plugin-fixture']` | `scripts/verify-plugins.sh` and the CLI tests |
| `@portara-io/cli` | the binary | Every command above; the built-in engines and destinations are registered in `src/registry.ts`, plugins are loaded by `src/plugins/` | `portara …` | — |
| Extras | scripts and recipes | The recipes under `examples/`; the `scripts/verify-m*.sh` proofs | — | See [10](#10-testing) |

### 4.1 Source API engine (M1)

Package `packages/connector-rest`, recipe `type: rest`.

**What it is for.** Any web API that returns JSON.

**What it does**

- Calls one request shape per **stream** (for example `customers`), and follows the
  pages until the API runs out.
- Signs in with one of: `api-key`, `bearer`, `oauth2-client-credentials`,
  `jwt-rs256`, or nothing.
- Follows pages with one of: `page`, `offset`, `cursor`, `continuation-key`,
  `last-record`, or nothing.
- Picks the records out of each response with a JSONPath such as `$.data[*]`.
- Respects a rate limit: a minimum gap between calls and a maximum number of calls
  per day. The daily count is remembered between runs.
- Retries failed calls with growing waits.
- Keeps a **disk cache** of every raw response, so re-running does not spend the
  API's call allowance. Modes: `read-through` (use the cache when fresh), `replay`
  (never touch the network), `record` (always fetch), `off`.

**Its bookmark** is a date. Each run asks for records changed since the bookmark,
minus a deliberate overlap, so late-arriving records are not missed. The receipt
numbers absorb the overlap.

**Profiles built on it.** A profile is a small package that specialises this engine for
one API: it plans the requests, maps each response record to a common shape and chooses
the key, while the engine supplies the HTTP client, the sign-in strategies, paging, the
rate limiter and the disk cache. Profiles are not built into `portara`; they ship as
plugins ([7.18](#718-using-a-connector-from-a-package)). A profile whose API needs an
interactive sign-in or consent adds a browser step, run once with
[`portara auth`](#portara-auth).

### 4.2 Source file engine (M2)

Package `packages/connector-files`. Six recipe types share the same machinery.

| Type | Reads | Notes |
| --- | --- | --- |
| `csv` | Any delimited text file: `.csv`, `.tsv`, `.txt` | Choose delimiter, quote, encoding, header row |
| `xlsx` | Excel workbooks | Choose the sheet and the header row. Dates and numbers are read from the cell, not from how Excel displays them |
| `json` | A JSON document or an NDJSON file | For a document, a dotted path to the array of records. Large files are streamed |
| `flr` | Fixed-length text: every field sits at fixed character positions | Give the line length, the lines to skip, and each column's start and length |
| `xml` | An XML file with one repeated element per record | Give the path of that element. Each record is flattened to fields such as `Customer.City` and `@id` |
| `pdf` | A PDF with a text layer and a table | Columns are cut at x positions on the page. Scanned PDFs (pictures of text) are not read |

**What it does**

- Reads every file matching `path`, which may be a pattern such as
  `./statements/*.xlsx`, in name order.
- Finds the header. Either a fixed row number, or no header with the column names
  given in the recipe, or (CSV and XLSX) `options.header`: the first row that holds
  the column names you list. The last one survives a title block that grows or
  shrinks.
- Converts the columns you declare under `fields`. Everything else stays text.

  | Field type | Options |
  | --- | --- |
  | `string` | The default. No entry needed |
  | `integer` | |
  | `decimal` | `scale`, `decimalSeparator`, `groupSeparator`, or `locale` (`en`, `de`, `el`, `fr`) |
  | `date` | `pattern`, for example `dd/MM/yyyy` |
  | `datetime` | `pattern`, `timezone` |
  | `boolean` | `trueTokens`, `falseTokens` |
  | `number` | A floating-point number. Never use it for money |

- Stamps each row with a receipt number: from `key.fields` if you name them,
  otherwise from the full content of the row.
- Deals with a row it cannot read according to `onError`. With `fail`, the default,
  the run stops and names the file, row and column. With `reject`, the row goes to a
  rejects file and the run continues, up to `maxRejects`.

**The three newer formats.** Each block below is a complete recipe from
[`examples/`](../../examples/).

*Fixed-length* (`examples/flr-generic.yml`). Positions start at 1 and count
characters. An amount written as digits only, such as `000001250`, takes
`impliedDecimals: 2` to mean 12.50.

```yaml
source:
  id: payments
  type: flr
  path: ./in/payments-*.txt
  options:
    encoding: windows-1253
    recordLength: 53
    skipLines: 1              # the header line
    skipFooterLines: 1        # the trailer line
    include: { start: 1, length: 1, equals: D }   # only lines marked D are data
    columns:
      - { name: id, start: 2, length: 10 }
      - { name: name, start: 12, length: 30 }
      - { name: amount, start: 42, length: 12 }
  fields:
    amount: { type: decimal, impliedDecimals: 2 }
key: { fields: [id] }
```

*XML* (`examples/xml-generic.yml`). `records` is the path of the repeated element,
root included. A repeated element inside a record becomes a list, and must be named
under `arrays`; an undeclared repeat is rejected.

```yaml
source:
  id: orders
  type: xml
  path: ./in/orders-*.xml
  options:
    records: Orders/Order
    arrays: [Lines/Line]
  fields:
    Total: { type: decimal }
    Date: { type: date, pattern: yyyy-MM-dd }
key: { fields: ['@id'] }     # @id is an attribute of the <Order> element
```

*PDF* (`examples/pdf-generic.yml`). The column edges are numbers on the page. Nobody
writes them by hand: run `portara detect` on the file and copy them. They belong to
one layout, so a report from another system needs its own recipe. `rowAnchor` is the
column that is filled on the first line of every row. A line without it is the
continuation of the row above.

```yaml
source:
  id: statement
  type: pdf
  path: ./in/statement-*.pdf
  options:
    header: { required: [Date, Description, Amount] }
    columns:
      - { name: Date, from: 40, to: 95 }
      - { name: Description, from: 95, to: 380 }
      - { name: Amount, from: 380, to: 470 }
    rowAnchor: Date
    ignoreLines: ['^Page \d+ of \d+$']
    endBefore: '^Closing balance'
  fields:
    Date: { type: date, pattern: dd/MM/yyyy }
    Amount: { type: decimal, locale: en }
  onError: reject
```

**The field map.** Without it, a record has the file's own column names. With a
`fieldMap`, the record holds only the fields you list, under the names you choose, and
the receipt number is computed over that record. Because the shape is fixed at the
source, the same data arriving as CSV and as PDF can get the same receipt numbers.
`key.fields` then name the new fields.

```yaml
  fieldMap:
    orderId: Order No
    origin: { const: legacy-erp }
    customer: { concat: [First, Last], separator: ' ' }
    status: { lookup: St, table: { A: active, D: deleted }, default: unknown }
    total: Total
    balance: { first: [Credit, { negate: Debit }] }
    address.town: Town/City
```

Each field is a column name, or one operation:

| Operation | Written as | Result |
| --- | --- | --- |
| Column | `Name`, or `{ from: Name }` | The column's value. Text is trimmed; blank text becomes empty |
| Nested value | `{ from: [customer, address, city] }` | A value inside a nested object (JSON records) |
| `const` | `{ const: value }` | A fixed text, number or true/false |
| `negate` | `{ negate: expr }` | The value with its sign flipped |
| `negate` by indicator | `{ negate: expr, when: expr, negative: [D], positive: [C] }` | Flipped when the indicator is in `negative`, unchanged when it is in `positive`. Any other value is an error |
| `concat` | `{ concat: [expr, …], separator: ' ' }` | The values joined as text; empty ones are skipped |
| `lookup` | `{ lookup: expr, table: { a: b }, default: x }` | The table value for the input |
| `capture` | `{ capture: expr, pattern: 'regex', group: 1 }` | One group of a regular expression match |
| `first` | `{ first: [expr, …] }` | The first value that is not empty |

Inside an operation, a bare word is always a column name. Fixed text is written as
`{ const: ', ' }`. A column that some exports lack gets `optional: true`; a value that
must be present gets `required: true`. A row the map cannot handle (a lookup with no
entry and no `default`, an unknown sign indicator) is a bad row, handled by `onError`
like any other.

`first` takes the first value that is not null, so if the export prints `0.00` (not a
blank) in the unused one of `Credit` and `Debit`, `first` returns that zero for every
row: declare `0.00`/`0,00` as `nullTokens` for those columns' file, or ask how unused
columns are printed.

**Its bookmark** is the list of files it has read in full, each recorded by name and
by a fingerprint of its content. On the next run:

- a file already in the list is skipped;
- a new file is read;
- a file whose content changed is read again;
- a file that had rejected rows is **not** added to the list, so it is read again
  once you have fixed it.

**`portara detect`** belongs to this engine. It looks at a file you have never seen
(CSV, XLSX, JSON, fixed-length, XML or PDF) and proposes the `source:` block: the format, the delimiter and encoding, the header
row, the column types, and a key. It also lists what it could not decide, as
questions. It never prints the contents of any cell, so its output is safe to paste
into a chat. Column and header names in its output are copied from the file, though:
check them before sharing the output, because a title line can be mistaken for a
header.

**Profiles built on it.** A profile can specialise the file engine for one export
layout: it fixes the format, finds the header by its column names, types the fields,
reshapes each row and chooses the key, so its recipe needs no `fields` block. Profiles
ship as plugins ([7.18](#718-using-a-connector-from-a-package)). Before writing one in
code, check whether a recipe is enough: `options.header` and a `fieldMap` cover most
layouts ([7.9](#79-reshape-a-file-with-a-field-map)). A code profile is only for what
a map cannot express.

### 4.3 Config-build engine (M3)

Two commands. `portara draft` writes a recipe by asking you questions.
`portara introspect` describes a source that already has a recipe.

**What `draft` does**, in order:

1. **Finds the engine.** It asks what kind of source this is (a file or an API),
   whether it is for a specific function (asked only when an installed engine declares
   one), and then which engine reads it. With a sample file the kind is already known, and the engine for the format
   `detect` recognised is offered first. `--type` answers all three at once.
2. **Fills in what the sample settles.** For a file it runs `detect`. For an API it
   reads a response you saved from it (`--sample-response`): where the list of records
   is, which field is unique in every record (the key), and which fields hold dates
   (possible bookmarks). Nothing else is read from the response.
3. **Asks what is left.** Everything the recipe needs that the sample did not settle:
   `detect`'s own questions, the sign-in and paging method of an API, and, for an
   engine whose manifest asks for them, the entries of its field map. The questions come from the
   engine's self-description (its manifest), so a new option in an engine becomes a new
   question with no other change. A column nobody maps stays unmapped: `draft` never
   guesses what a column means.
4. **Checks the draft** exactly as `portara validate` does. A problem becomes a
   question at the same address.
5. **Tries it.** For a file, the draft reads the sample (up to 200 rows) and reports
   rows read, rows rejected and distinct receipt numbers. A column that rejects rows
   is asked about, unless you already answered for it. For an API, only with `--trial`, because it
   calls the API, and with the real credentials from your environment: an unset
   variable stops it before any call.
6. **Writes the recipe**, to `--out` or the screen. On a terminal it first shows the
   first five rows as the recipe reads them.

**Two ways to answer.** On a terminal, `draft` asks each question itself. With
`--json`, or when a script runs it, `draft` prints the open questions and stops; you
write the answers into a file and call it again with `--answers`. Each question has an
address such as `/source/fields/Date/pattern`, the same address `validate` uses. The
command remembers nothing between calls, so an AI assistant or a shell script can run
the loop. The rules are in [specs/draft-protocol.md](../../specs/draft-protocol.md).

**What `introspect` writes.** It reads up to 200 rows through the engine (an API
through its cache and daily budget) and writes `.portara/profiles/<source id>.json`:
for each field its type, how many are empty, how many distinct values, the shapes of
the values (`99/99/9999`: a letter becomes `A`, a digit `9`), and which fields could
serve as the key or the bookmark. It never writes a value. With `--samples n` it also
writes a few real values per field into a separate file that only you can read
(mode `0600`), and never prints them. The format is in
[specs/source-profile.md](../../specs/source-profile.md).

There is no AI model in either command, and nothing leaves your machine. An AI
assistant can drive `draft --json`; what it sees is questions, column names, shapes and
counts, never a value. The only place `draft` shows a value is the five-row preview on
your own terminal.

**Honest limits.** Neither command has been run against a live production API; both
were tested on recorded responses and on the local test server. `--trial` against a real API
is unproven. The questions' wording has been read only by the person who wrote them; a
poor question is fixed by a better `description` in the engine's manifest.

### 4.4 Transform engine (M4)

The transform engine reads the ledger that `extract` wrote, applies the `transforms:`
block of the recipe to every record, and writes two files: the **clean file** with
the records that passed every step, and the **failed file** with the records that did
not. It is `@portara-io/transform`, run with `portara transform`. It needs no source, no
network and no database: a ledger in, two ledgers out.

```yaml
transforms:
  - map:
      amount: { cast: decimal, scale: 2 }
  - rules:
      - when: "description|lower|contains('tesco')"
        set: { category: groceries }
      - when: 'true'
        set: { category: other }
  - lookup:
      field: category
      into: budgetLine
      table: { groceries: Living, other: Unbudgeted }
      onMiss: fail
```

The steps run in the order written. Each record goes through all of them, one after
the other:

| Step | What it does |
| --- | --- |
| `map` | Per output field: take it `from` another field, `cast` it (`string`, `integer`, `number`, `decimal`, `boolean`, `date`, `datetime`, with the locale-aware parsers the file engine uses), give it a `default`, or compute it with an `expression` |
| `filter` | Keep the records for which an expression is true; the others are dropped and counted |
| `derive` | Add fields computed from the record as it was when the step started |
| `lookup` | Add a field from a table, written inline or in a two-column CSV file. `onMiss` says what a missing entry does: `keep` the record, set the field to `null`, or `fail` the record. A table with a duplicate key is rejected when the recipe is checked |
| `rules` | An ordered list of `when` / `set`. The first rule that matches sets its fields and the rest are skipped. The list is inline or in a separate YAML file (a **rules file**). Put a catch-all `when: 'true'` last |
| `script` | Your own JavaScript, for what the steps above cannot say (see below) |
| `llm-classify` | Asks a Claude model to place the rows that still have no category in a taxonomy, using your instructions. Needs `instructions` and `send`; see below and [7.17](#717-classify-rows-with-claude) |

Every option of every step, with an example of each and the output of a real run, is
in [7.14](#714-how-to-transform-every-step-with-an-example).

Expressions are small and sandboxed. You can read fields, compare, do arithmetic and
use these helpers: `lower`, `upper`, `trim`, `length`, `number`, `abs`, `contains`,
`startsWith`, `endsWith` and `matches` (a regular expression, with only the `i`
flag). Nothing else is reachable, and `__proto__`, `constructor` and `prototype` are
rejected when `portara transform` compiles the recipe, before any record runs (exit
`3`); `portara validate` does not compile expressions.

**The receipt number never changes.** A transform may change a record's content, never
its receipt number or the rest of the stamp (`meta`). The word is "never re-keys". If
a script returns a record with a different stamp, the whole run stops with an error,
because a destination merging on the receipt number would otherwise end up with
duplicates.

**`fieldMap` or `transforms:`?** There are two ways to reshape a record and they
sit on opposite sides of the receipt number:

- **Before the key: `fieldMap`.** It shapes the record inside the file engine, and the
  receipt number is computed over the mapped record. It only exists for file sources.
- **After the key: `transforms:`.** It works on records that already carry their
  receipt number, from any source, and never re-keys.

Rule of thumb: if the change decides which records are the same record (which columns
make the key, how two files line up), it belongs in the `fieldMap`. If the change is
about what you want the record to look like afterwards (a cast, a category, a budget
line), it belongs in `transforms:`.

**Records that fail.** A record that cannot pass a step (a lookup with no entry and
`onMiss: fail`, a cast that cannot read the value) is not an error for the run. It
goes to the failed file with the name of the step and the reason, and the run
continues. For every step, the number of records in equals the number out, plus the
number failed, plus the number dropped; only `filter` and `script` can drop. Failed
records do not change the exit code: the run still ends with `0`. Set
`exceptions: { maxRowErrors: n }` (or `--max-row-errors n`) to stop a run that is
producing too many: when more than `n` records have failed the run stops with exit
`1`, and neither file gets an `end` line, so both read as interrupted. The failures up
to that point are in the failed file.

**Classifying with a model.** `llm-classify` goes after `rules`, so that the free,
exact rules place what they can and only the rest is sent. For each row it selects (by
default, a row whose `category` is empty) it sends the fields listed in `send` and
nothing else, in batches, with your instructions and the optional taxonomy as the fixed
part of the request. It writes `categoryGroup`, `category`, `categoryDetail`,
`categoryConfidence`, `categoryMethod` (`llm`), a one-sentence `categoryNote` and
`flags`. **A row the model cannot place is kept, never failed or dropped**: whatever
went wrong (no answer, a bad one, a category outside the taxonomy, a confidence below
`minConfidence`, an outage, a refusal), the row stays in the clean file with the four
category fields `null`, `categoryMethod: unclassified`, the reason in `categoryNote`
and `needs-review` in `flags`. The filter for your manual review is
`categoryMethod == 'unclassified'`. Answers are cached under `<work-dir>/llm-cache/`,
so a rerun makes no call and writes an identical file; a row that got no answer at all
(missing, cut off, provider down, refusal) is not cached and is asked again; an answer the
step rejected (wrong shape, outside the taxonomy, low confidence) is cached as returned
and marks the same row again next run. With no `taxonomy:` the step is in **open mode**:
the model
proposes the names and the step writes `categories.discovered.yml` next to the recipe for
you to review and then use as the taxonomy. The draft is regenerated on every open-mode
run while it keeps its generated header line; once you edit it and remove that line it is
left alone, and the fresh draft is written to `categories.discovered.new.yml`.
The receipt number and the rest of the stamp
are never touched. The only way this step fails a row is a `when` expression that
throws. Without an API key and with rows to send, the command exits `4` before any
call. How to run it, with output, is [7.17](#717-classify-rows-with-claude).

**Scripts.** A `script` step names an ES module that exports
`apply(rows, ctx)` and returns `{ ok, failed }`. How to write one, with four worked use
cases, is [7.15](#715-scripting-a-transform-step). A script must give the same output for
the same input (no clock, no random numbers, no network), because the engine's promise
that a second run is byte-identical depends on it. The engine cannot check this for
you. A script that throws stops the run; to fail one record, return it in `failed`.

**Same input, same output.** The two files carry the input's run id, timestamps and
bookmark, and nothing about the transform run itself, so running the same transform on
the same ledger twice writes files that are byte-identical. The failed file uses the
same format as the ledger, with a `failed` line in place of a `row` line.

**Checking the steps.** `portara validate` checks the whole `transforms:` block
against the engine's step catalog before anything runs, and points at the line at
fault. For `llm-classify` it checks the option names, that `send` names no account, card
or whole-record field, and that at most one step is in open mode; the instructions and
taxonomy files are read when `portara transform` compiles the recipe, and a missing or
invalid one exits `3` there.

**Honest limits.** Every failure a built-in step can produce is final (`terminal`);
the `retryable` class exists for scripts. (`llm-classify` never produces `retryable`, and
produces `terminal` only for a `when` expression that throws: otherwise it marks rows
instead of failing them.) A lookup file can
be CSV only, not XLSX. `--in` takes one file, not a folder of files per stream.

### 4.5 Load engine (M5)

The load engine reads the clean file that `transform` wrote and records it in the
medium named by the `target:` block of the recipe. It is `@portara-io/load`, run with
`portara load`, and it knows nothing about where the records came from. The destinations
are `postgres` and `mysql` (package `@portara-io/connector-sql`) and `ndjson`, `csv` and
`json` (in `@portara-io/connector-files`).

It reads the file **twice**. The first pass works out the table's columns from the
stream's description and the values that actually occur (a column that holds only
whole numbers is an integer; one that also holds `1.5` is widened to a number; a
column of text stays text). The second pass writes the records in batches. A record the
target refuses is isolated by splitting its batch in half until the one bad record is
found, and goes to the load's failed file; the rest of the batch is written.

**The receipt number is the row's identity.** It is stored in a column called
`_portara_key`, and `merge` (the default) is a true upsert on it: a record that is
already there is replaced, never duplicated. That is why running a load again after a
crash, or over an overlapping window, is safe. See [7.13](#713-load-a-clean-file).

**Honest limits.** One stream per file. File targets with `merge` read the whole target
file into memory and rewrite it. Loading uses batched inserts, not `COPY`. There is no
column rename in `target:`; rename in the `transforms:` block, which is the one place for
it.

### 4.6 Source SQL engine (M5.75)

Package `packages/connector-sql`, recipe `type: postgres` or `type: mysql` in the
`source:` block. The same package writes to those databases as a target (4.5); this is
the reading side. It reads one **table**, or the rows of one `SELECT` you write (a
**query source**), and writes the ledger like any other source, so `transform` and
`load` work on it unchanged. Example:
[`examples/postgres-nightly-sync.yml`](../../examples/postgres-nightly-sync.yml), a
Postgres table synced every night into another Postgres database.

```yaml
# A table
source:
  id: crm
  type: postgres                       # or mysql
  connection: ${env.CRM_URL}           # postgres://user:pw@host:5432/db, mysql://user:pw@host:3306/db
  schema: public                       # optional: the Postgres schema, or the MySQL database
  table: customers                     # or schema-qualified: public.customers
  columns: [customer_id, name, email, updated_at]   # optional; default every column
  cursorField: updated_at              # optional; see "The cursor column" below
incremental: { cursorField: updated_at, overlap: 1h }   # the same, at the recipe level
```

```yaml
# A query source: any SELECT, read as one stream
source:
  id: crm
  type: postgres
  connection: ${env.CRM_URL}
  stream: active_customers             # required with query: the stream's name
  query: SELECT customer_id, name, updated_at FROM customers WHERE active
  cursorField: updated_at
  orderBy: [customer_id]               # query only: tie-breakers after the cursor column
key: { strategy: natural, fields: [customer_id] }
```

| Option | What it does | Default |
| --- | --- | --- |
| `connection` | The database address. Always an environment reference, never the password in the file | required |
| `schema` | The Postgres schema, or the MySQL database, that holds `table` | the connection's default |
| `table` or `query` | What to read: one of the two, never both | required |
| `stream` | The stream's name in the ledger. Required with `query` | the table's name |
| `columns` | The columns to read. The cursor column, the primary key and the key fields must be among them | every column |
| `cursorField` | The cursor column (also `incremental.cursorField`; the source-level one wins) | a single-column primary key |
| `orderBy` | Query sources only: columns that make the order total, after the cursor column | — |
| `batchSize` | Rows per batch, and so per checkpoint line | `1000` |
| `statementTimeoutMs` | The longest one statement may run before the database cancels it | `300000` (5 minutes) |
| `onError` | Rows NULL in the cursor column: `fail` stops the run, `reject` reads on without them | `fail` |
| `maxRejects` | More such rows than this stops the run even with `onError: reject` | `100` |

The recipe-level blocks apply too: `incremental: { cursorField, overlap, overlapDays,
start }` and `key: { strategy, fields }`.

**Read-only by construction.** Every read runs in one read-only transaction at
`REPEATABLE READ`, so all its pages see the same moment of the database, with the
statement timeout set before the first page. The database itself would refuse a write
through it. The engine never sends `SELECT *`: it names the columns, from `columns` or
from the table's own description.

**The receipt number.** For a table, the primary key (a `natural` key). `key: { fields:
[…] }` names other columns instead. A table with no primary key, and a query without
`key.fields`, gets a content hash of the whole row; identical rows are told apart by a
counter, so reading the same table twice gives the same numbers.

**The bookmark** is a **keyset** bookmark: the last value of the cursor column, written
after every batch (`cursor: { kind: "keyset", value: … }`). The rows are read in the order
of the cursor column, then the primary key, so the order is total and the same on every
read. The next run starts **at** the bookmark value, inclusive (`>=`), so it re-reads
the rows that share the last value; the receipt numbers absorb them. With a date or
timestamp cursor column, `incremental.overlap` (`1h`) or `overlapDays` moves the start
back further, for rows that commit late with an earlier time. Without a bookmark, a run
reads the whole table, or from `incremental.start` when it is set.

**`--since`** works when the cursor column holds dates or timestamps: `portara extract
recipe.yml --since 2026-11-01` (or `--since 7d`) reads from that date and ignores the
bookmark for the read. On any other cursor column (an id, say) the run stops with exit
`1`: `incremental.start needs a date or timestamp cursor column`.

#### The cursor column

Choose it once, with care: it decides which rows the next run sees.

- **It must sort in a clear, unambiguous way, and it must never be NULL.** Good choices:
  an auto-increment id or a sequence; a **time-ordered** identifier such as a UUIDv7 or a
  ULID; or an `updated_at` that the application reliably sets on every insert and update.
- **A random UUID (v4) is not a cursor.** It is unique and it sorts, but it is not
  ordered by time: a new row lands anywhere in the sort order, often before the bookmark,
  and an incremental read never sees it. Use a random UUID as the key, never as the
  cursor column.
- **A NULL has no place in the order.** Before every read the engine looks for rows whose
  cursor column is NULL and writes them to
  `<workDir>/rejects/<runId>/<streamId>.ndjson` (`.portara/rejects/…` by default). With
  `onError: fail` (the default) the run then stops with exit `1` and names that file.
  `onError: reject` reads on without those rows (the warning shows only with
  `--verbose`, and the `--json` report does not count them), up to `maxRejects`. That
  keeps the run going but leaves the rows out of every run until they change. The clean
  fix is a cursor column that cannot be NULL (`NOT NULL` in the table), or, in a query
  source, `COALESCE(updated_at, created_at) AS changed_at` with `cursorField: changed_at`.
- **Floats are refused.** A `real`, `double` or `float` column cannot be a cursor: its
  values do not compare exactly once sent back to the database. The run stops with exit
  `1` and says so. Exact types work: integers, `numeric`/`decimal`, dates, timestamps,
  text.
- **Query sources are not inspected** before the read, so the engine cannot check their
  column types. Order a query by exact, non-binary columns: binary columns and floats in
  `cursorField` or `orderBy` are unsupported, and on MySQL so are integers above 2^53 and
  wide decimals. A read whose paging stops moving fails rather than loops.

No `cursorField` and no single-column primary key means no bookmark: every run reads the
whole table, which is fine for a small one loaded with `merge`.

**Honest limits.** One table or query per recipe. MSSQL and Oracle are not supported.
Tested against `postgres:16` and `mysql:8` containers; not yet against a production
database. A how-to with a real run is [7.16](#716-read-a-postgres-or-mysql-table).

### 4.7 The run manager (M6, optional, not built)

Will chain the three steps itself, resume after a crash, keep bad records in a hold
tray, retry them, reconcile against the source and run on a schedule. Everything it
adds is optional; the three commands work without it. A section will be added here
when M6 ships.

### 4.8 Where transformation takes place

A record changes shape in up to four places on its way from the source to the target.
The receipt number is the dividing line: the first two happen **before** it is
computed and so decide which records are the same record; the last two happen
**after** it and can never change it.

| | Where | What changes | Who writes it | Runs in |
| --- | --- | --- | --- | --- |
| 1 | **Profile map** | The source's raw record becomes the profile's common shape: the profile chooses the field names, the formats and how many rows one source record becomes. | The profile's author, in code | `portara extract`, sources read through a profile |
| 2 | **Field map** | The file's columns become the fields you name: `from`, `const`, `negate`, `concat`, `lookup`, `capture`, `first`. | You, in the recipe: `source.fieldMap` | `portara extract`, file sources |
| — | **The receipt number is computed** over the record as it stands here, and the stamp (`meta`) is attached. From this line on the record's identity is fixed. | | `@portara-io/core` key functions, or a profile's own key rule | end of `portara extract` |
| 3 | **Transforms** | Casts, defaults, computed fields, filters, lookups, categories by rules, scripts. A record that fails a step goes to the failed file. | You, in the recipe: the `transforms:` list | `portara transform` |
| 4 | **Load typing** | No change to values. The first pass over the clean file decides each column's type (whole numbers become an integer column, mixed become a number, the rest text) and creates or widens the table; the second pass writes. | Portara, from the data and the stream description | `portara load` |

Three consequences follow:

- **Fix identity early, meaning late.** If a change decides which rows are duplicates
  of each other (which columns make the key, how one export's columns line up with
  another's), it must be in the profile map or the field map (for a database source,
  in the `query:` itself). If a change is about what
  you want the row to look like (a category, a budget line, a cast), put it in
  `transforms:`, where re-running it is free and cannot create a duplicate.
- **A profile does step 1 for you.** A row read through a profile arrives in the
  ledger already in the profile's common shape, with the profile's key. The
  `transforms:` block is for what comes after: categories, budget lines, your own
  column names.
- **One ledger, many targets.** Because nothing after the key changes the key, the same
  clean file can be loaded into MySQL and into a CSV file, and both carry the same
  receipt numbers.

For the full step list see [4.4](#44-transform-engine-m4) and, for every option with an
example, [7.14](#714-how-to-transform-every-step-with-an-example); for the field-map operations
see [4.2](#42-source-file-engine-m2) and [7.9](#79-reshape-a-file-with-a-field-map).

## 5. Setup

You need Node 22 and pnpm 10.

```bash
cd portara
nvm use            # switches to the Node version in .nvmrc; run `nvm install` once if it is missing
pnpm install
pnpm build
```

If a command fails with `ERR_PNPM_UNSUPPORTED_ENGINE`, the terminal is on the wrong
Node version. Run `nvm use` and try again.

The program is `apps/cli/dist/bin.js`. To type `portara` instead of the full path,
set a shortcut for the current terminal, from the repository root:

```bash
alias portara="node $PWD/apps/cli/dist/bin.js"
portara --version
```

The rest of this guide uses `portara`. Without the shortcut, write
`node apps/cli/dist/bin.js` in its place.

Run `pnpm build` again after pulling new code.

## 6. The commands

Every command accepts `--json` for machine-readable output, and every command ends
with one of these exit codes:

| Code | Meaning |
| --- | --- |
| 0 | Success |
| 1 | Error while running, for example a row that cannot be read |
| 2 | Wrong usage, or a file that cannot be opened |
| 3 | The recipe is invalid |
| 4 | Sign-in required: run `portara auth` |

### `portara connectors list`

Shows the installed engines and profiles, and where each comes from.

```text
Usage: portara connectors list [options]

List connector manifests, each with its origin: builtin or a plugin package

Options:
  --plugin <name>  load engines from this plugin package; repeat for several
                   (default: [])
  --all-plugins    load every installed plugin (see plugins list)
  --json           machine-readable output
  -h, --help       display help for command
```

```bash
portara connectors list
portara connectors list --json     # full manifests: every option, with descriptions and examples
portara connectors list --plugin @portara-io/plugin-fixture    # the built-ins plus a plugin's engines
```

```text
ID                 KIND         VERSION  ORIGIN                   NAME
rest               source       0.0.0    builtin                  Generic REST API
csv                source       0.0.0    builtin                  CSV files
xlsx               source       0.0.0    builtin                  Excel workbooks (.xlsx)
json               source       0.0.0    builtin                  JSON and NDJSON files
flr                source       0.0.0    builtin                  Fixed-length record files
xml                source       0.0.0    builtin                  XML files
pdf                source       0.0.0    builtin                  PDF tables (text PDFs)
postgres           source       0.0.0    builtin                  PostgreSQL
mysql              source       0.0.0    builtin                  MySQL
postgres           destination  0.0.0    builtin                  PostgreSQL
mysql              destination  0.0.0    builtin                  MySQL
ndjson             destination  0.0.0    builtin                  NDJSON file
csv                destination  0.0.0    builtin                  CSV file
json               destination  0.0.0    builtin                  JSON file
```

With `--plugin @portara-io/plugin-fixture` (the repository's test plugin) three more
lines appear, with the package as their origin: the sources `fixture` and `fixture-auth`
and the target `memory`. In `--json` every manifest carries `origin` (`builtin` or the package name).

`postgres` and `mysql` appear twice: once as a source, once as a target. The repository
keeps the `--json` output, with no plugin loaded, in `specs/connectors.json`. After changing a manifest,
regenerate it; the generator formats the file with Prettier itself, so
`pnpm format:check` stays green:

```bash
pnpm connectors:registry
```

### `portara plugins list`

Lists the plugin packages installed here: every package in `node_modules`, from the
current folder up, whose `package.json` has `"portara": { "plugin": 1 }`. No plugin code
runs. `--check` loads each one and shows its engines or its error, and exits `1` when any
fails. See [7.18](#718-using-a-connector-from-a-package).

```text
Usage: portara plugins list [options]

List installed plugins, found by the "portara": { "plugin": 1 } marker in
node_modules — no plugin code runs

Options:
  --check     load each plugin and report its engines or its errors; exit 1 if
              any fails
  --json      machine-readable output
  -h, --help  display help for command
```

```text
NAME                        VERSION  PATH
@portara-io/plugin-fixture  0.0.0    node_modules/@portara-io/plugin-fixture
```

### `portara validate`

Checks a recipe before anything runs. Each problem is reported with the address of
the line at fault. It first loads the packages the recipe names under `plugins:`; a
package that fails to load is a problem at `/plugins/<n>` (see
[7.18](#718-using-a-connector-from-a-package)), and `--json` lists the plugins that
loaded, with their engines.

```bash
portara validate my-pipeline.yml
```

```text
✖ my-pipeline.yml: 1 problem
  /source/path  is required
```

A `source.type` or `target.type` that this build does not have is an error, exit `3`,
not a warning:

```text
✖ bad.yml: 1 problem
  /source/type  no registered connector "sqlite"; this build cannot run it. If it comes from a package, add it under plugins:
```

```text
✖ bad.yml: 1 problem
  /target/type  no registered destination "sqlite"; this build cannot run it. If it comes from a package, add it under plugins:
```

An environment reference that is not set is reported the same way, so set the
variables before validating a database recipe:

```text
✖ examples/postgres-nightly-sync.yml: 2 problems
  /source/connection  env var CRM_URL is not set
  /target/connection  env var DW_URL is not set
```

### `portara detect`

Examines a CSV, XLSX, JSON, fixed-length, XML or PDF file and proposes a `source:`
block.

```text
Usage: portara detect [options] <file>

Examine a CSV, XLSX, JSON, fixed-length, XML or PDF file and propose the source
block of a pipeline, with what it could not decide

Arguments:
  file               the file to examine

Options:
  --type <type>      csv | xlsx | json | flr | xml | pdf (default: detected)
  --sample-rows <n>  rows to sample for types (default 200)
  --json             machine-readable output
  -h, --help         display help for command
```

```bash
portara detect ./data/export.csv
portara detect ./data/export.dat --type csv      # say what it is when it cannot tell
portara detect ./data/big.xlsx --sample-rows 1000
portara detect ./data/layout.dat --type flr      # a fixed-length file with no blanks between columns
```

How it chooses the type: a `.csv` or `.tsv` file is always CSV. A file that starts with
`<` is XML. A PDF is recognised by its first bytes. Other text is proposed as
fixed-length only when every line has the same length and the lines cut into at least
two columns separated by blanks. If your fixed-length file has no blanks between its
columns, pass `--type flr`. For a PDF, the header is a line of two or more titles
without digits; a table whose titles contain digits gets a question instead of a
proposal. Detect never prints a value from the file; column and header names are
copied from it, so check them before sharing the output, because a title line can be
mistaken for a header.

### `portara draft`

Writes a recipe by interview. On a terminal it asks; with `--json` it prints the open
questions and stops (see [7.10](#710-write-a-recipe-with-an-ai-assistant-or-a-script)).

```text
Usage: portara draft [options] [sample]

Write a pipeline YAML by interview: questions from the connector manifest,
pre-filled from a sample file or a saved API response, validated and tried
before it is written

Arguments:
  sample                    a sample file of the source (file engines)

Options:
  --type <id>               the engine or profile (see connectors list); asked
                            when absent
  --sample-response <file>  a saved JSON response, for API engines
  --answers <file>          JSON { "<json-pointer>": answer } from a previous
                            --json run
  --out <path>              where to write the YAML (default: stdout when
                            complete)
  --all                     ask optional properties too
  --trial                   API engines: extract a sample through the cache
                            after validation
  --no-trial                file engines: skip the trial extraction
  --sample-rows <n>         rows to sample and to try (default 200)
  --work-dir <path>         state directory for an API trial (default .portara)
  --plugin <name>           load engines from this plugin package; repeat for
                            several (default: [])
  --all-plugins             load every installed plugin (see plugins list)
  --json                    machine-readable output; implies non-interactive
  -h, --help                display help for command
```

```bash
portara draft ./data/jan.csv --out jan.yml                     # a file: answer on the terminal
portara draft ./data/jan.csv --type <id> --plugin <package> --out jan.yml   # an engine that comes from a plugin
portara draft --type rest --sample-response resp.json --out api.yml
portara draft ./data/jan.csv --answers answers.json --out jan.yml --json
```

An incomplete draft is not an error: the report says `"status": "needs-answers"` and
the exit code is 0. When the engine comes from a plugin given with `--plugin`, the recipe
it writes names that package under `plugins:`.

### `portara introspect`

Describes a source that has a recipe: fields, types, counts, shapes, and the fields
that could be the key or the bookmark. Never a value.

```text
Usage: portara introspect [options] <file>

Profile a configured source into .portara/profiles/<sourceId>.json: fields,
types, counts, masked shapes, candidate keys and cursors — never a value

Arguments:
  file               pipeline YAML file

Options:
  --stream <name>    stream to profile; repeat for several (default: all)
                     (default: [])
  --sample-rows <n>  rows to read per stream (default 200)
  --samples <n>      also write up to n raw values per field to
                     <sourceId>.samples.json, mode 0600 (default 0)
  --cache <mode>     override the connector cache mode: read-through | replay |
                     record | off
  --work-dir <path>  state directory for caches, sessions and profiles (default
                     .portara)
  --out <path>       write the profile here instead of the work dir
  --verbose          engine logs as JSON on stderr
  --json             machine-readable output
  -h, --help         display help for command
```

```bash
portara introspect jan.yml
portara introspect api.yml --cache replay        # an API: from the responses already on disk
portara introspect jan.yml --samples 3           # also a private file with three values per field
```

### `portara auth`

For an engine or profile with an interactive sign-in or consent step this runs the browser
sign-in and stores the session under `.portara/auth/`; it is needed once, and again when the
session expires. For an engine with no sign-in step, such as `csv` or `rest`, both
commands exit `2` with `connector "csv" has no interactive auth`: its credentials, if
any, go in the recipe's `auth:` block.

```bash
portara auth my-source.yml                # opens the sign-in page and waits for the redirect
portara auth my-source.yml --paste        # paste the redirect address by hand instead
portara auth login my-source.yml          # the same as the first line, spelled out
portara auth status my-source.yml         # valid, expiring, expired or missing
```

### `portara extract`

Reads the source and writes the ledger.

```bash
portara extract my-pipeline.yml --out out.ndjson --cursor-file cursors.json
```

| Option | What it does |
| --- | --- |
| `--out <path>` | A file for one stream, a folder for several, or `-` for the terminal |
| `--cursor-file <path>` | Where bookmarks are kept. Read at the start, rewritten at the end. Without it every run starts from the beginning |
| `--stream <name>` | Extract only this stream. Repeat for several |
| `--cache <mode>` | API engines only: `read-through`, `replay`, `record`, `off` |
| `--since <date\|Nd>` | Backfill: start every stream at this date (`YYYY-MM-DD`, an ISO date-time or `<N>d`, days back), ignoring the cursor file for the read; the cursor file is then rewritten with this run's end cursor. A date after today, an engine with no window start, or a selected `rest` stream with its own `window.start` exits 2. A `postgres` or `mysql` source takes it only when its cursor column holds dates or timestamps; otherwise the run exits 1 |
| `--work-dir <path>` | Where caches, sessions and rejects live. Default `.portara` |
| `--verbose` | Engine log lines on the error stream |
| `--json` | A report: rows, batches, bookmark, and for files the counts read, skipped and rejected |

### `portara transform`

Reads a ledger, applies the `transforms:` block, writes the clean file and the failed
file.

```bash
portara transform my-pipeline.yml --in tx.ndjson --out clean.ndjson
portara transform --help
```

```text
Usage: portara transform [options] <file>

Apply the transforms: block (including llm-classify) to an extracted NDJSON
stream — clean rows out, poison rows to the failed stream, key and meta
untouched

Arguments:
  file                  pipeline YAML file

Options:
  --in <path>           input NDJSON from extract, or - for stdin
  --out <path>          clean NDJSON output, or - for stdout
  --failed <path>       failed-stream NDJSON (default: <out>.failed.ndjson;
                        failed.ndjson with --out -)
  --max-row-errors <n>  abort after more than n failed rows (overrides
                        exceptions.maxRowErrors)
  --work-dir <path>     state directory (default .portara)
  --verbose             engine logs as JSON on stderr
  --json                machine-readable output
  -h, --help            display help for command
```

| Option | What it does |
| --- | --- |
| `--in <path>` | The ledger to transform: a file from `extract --out`, or `-` for the terminal's input |
| `--out <path>` | The clean file, or `-` for the terminal's output. With `-` the report goes to the error stream |
| `--failed <path>` | The failed file. Default: the `--out` name with `.failed.ndjson` in place of `.ndjson` (`failed.ndjson` when `--out` is `-`) |
| `--max-row-errors <n>` | Stop when more than `n` records have failed. Overrides `exceptions.maxRowErrors` in the recipe |
| `--work-dir <path>` | Where the step cache lives, `<path>/llm-cache/` (default `.portara`) |
| `--json` | A report: records read, ok, failed and dropped, the same counts per step, the bookmark, and `aborted`. When the recipe has an `llm-classify` step it also has an `llm` section: `calls`, `failedCalls`, `sent`, `cacheHits`, `unclassified`, `inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens`, `estimatedUsd` (`null` for a model without a known price) and, in open mode, `discovered` (the names found). The human report adds an `llm` line (`1 calls · 0 cached · 4 sent · 2 unclassified · ~$0`). On exit `4` the report carries a top-level `instructions` |

**Environment.** `PORTARA_LLM_FIXTURE=<answers.json>` replaces the model with recorded
answers (`{ "answers": [ { "match": { … }, "answer": { … } } ] }`): for tests and
offline proofs, no key and no network needed. Otherwise the key is `ANTHROPIC_API_KEY`
or the step's own `apiKey: ${env.NAME}`.

Exit codes: `0` finished (even with failed or unclassified records), `1` the run stopped
(too many failures, a script error or a script that changed a stamp), `2` the input or
output cannot be opened, `3` the recipe or the input ledger is invalid (or the model
provider rejected the request), `4` an `llm-classify` step has rows to send and no
usable API key.

### `portara load`

Reads a clean ledger and records it in the recipe's `target:`.

```bash
portara load my-pipeline.yml --in clean.ndjson
portara load my-pipeline.yml --in clean.ndjson --dry-run
portara load --help
```

```text
Usage: portara load [options] <file>

Record a clean NDJSON stream in the target: a database table or a file — merge
is a true upsert on the idempotency key

Arguments:
  file                  pipeline YAML file

Options:
  --in <path>           clean NDJSON from transform (or extract), or - for stdin
  --failed <path>       rejected-rows NDJSON (default: <in> with .ndjson →
                        .load-failed.ndjson)
  --dry-run             plan only: print the schema diff and the exact DDL,
                        write nothing
  --max-row-errors <n>  abort after more than n rejected rows (overrides
                        exceptions.maxRowErrors)
  --work-dir <path>     state directory (default .portara)
  --verbose             engine logs as JSON on stderr
  --json                machine-readable output
  -h, --help            display help for command
```

| Option | What it does |
| --- | --- |
| `--in <path>` | The ledger to load: normally the `--out` file of `portara transform`. `-` reads the terminal's input (it is staged to a file under the work directory first, because the loader reads its input twice) |
| `--failed <path>` | The file for rows the target refused. Default: the `--in` name with `.load-failed.ndjson` in place of `.ndjson` (`load-failed.ndjson` when `--in` is `-`). It must not be the `--in` file |
| `--dry-run` | Work out what a load would do and print it, without writing a row, running any SQL or creating the file |
| `--max-row-errors <n>` | Stop when more than `n` rows have been refused. Overrides `exceptions.maxRowErrors` in the recipe |
| `--json` | A report: `rows` (`read`, `written`, `rejected`), `batches`, `ddl` (the schema diff and its exact statements), `mode`, the `target`, the input's `cursor`, `aborted` and `dryRun`; plus `rollbackError` when an abort's own rollback failed |

Exit codes: `0` finished (even with rejected rows), `1` the run stopped (too many
rejected rows, or a database error that is not about one row), `2` a file cannot be
opened or written (the `--in` file, the `--failed` file), `3` the recipe, the `target:`
block or the input ledger is invalid (an unknown target type, a write mode the target
cannot do, a CSV header that no longer matches, `ddl: none` with changes pending).

## 7. How-to

### 7.1 Extract a file you have never seen

0. **Or let `portara draft` do steps 1 to 3 for you.** It runs `detect`, asks only
   what the file does not settle, checks the result, tries it on the file and writes
   the recipe. The file in this run is the one `scripts/verify-m3.sh` builds: 30 rows
   of `Id;Date;Amount;Memo`, where no day is above 11, so every date could be read
   either way. Empty lines below are Enter, which takes the default.

   ```bash
   portara draft jan.csv --out jan.yml
   ```

   ```text
   Which engine reads this source?  [/source/type]
     1) CSV files  — Reads delimited text files with a declared encoding, header row and per-column types; infers the rest.
     2) Excel workbooks (.xlsx)  — Reads one sheet of an .xlsx workbook with a header row and per-column types.
     3) JSON and NDJSON files  — Reads a JSON array (optionally under a path) or newline-delimited JSON.
     4) Fixed-length record files  — Reads text files whose columns sit at fixed character positions, with lines to skip and a marker filter. Trailing signs and packed decimals are not supported.
     5) XML files  — Reads one record per repeated element, flattened to dotted field names (Customer.City, Total.@Ccy), as a stream. Parent values are not inherited.
     6) PDF tables (text PDFs)  — Reads one record per table row of a PDF that has a text layer. Column edges, the row anchor and the lines to ignore come from the YAML; scans, forms, rotated pages and encrypted files fail.
     (default: "csv")
   >
   Pipeline name  [/pipeline]
     (default: "jan")
   >
   Source id (part of every row; choose once)  [/source/id]
     (default: "jan")
   >
   A file path or glob, relative to the working directory. Matches are read in name order.  [/source/path]
     (default: "jan.csv")
   >
   1-based row of the column names; rows above it are ignored. 0 = no header, then `columns` is required.  [/source/options/headerRow]
     (default: 1)
   >
   Natural key columns, in order.  [/key/fields]
     1) Id
     2) Date
     3) Amount
     4) Memo
     (default: ["Id"])
   >
   every date fits more than one pattern  [/source/fields/Date/pattern]
     1) MM/dd/yyyy
     2) dd/MM/yyyy
   > 2
   values such as "1,5" may be decimals with a comma separator  [/source/fields/Amount]
     1) {"type":"decimal","decimalSeparator":","}
   > 1

   preview (first 5 rows, shown on this terminal only):
     Id  Date        Amount  Memo
     1   2026-04-02  1.50    ZQX-SENTINEL-7731-1
     2   2026-04-03  2.50    ZQX-SENTINEL-7731-2
     3   2026-04-04  3.50    ZQX-SENTINEL-7731-3
     4   2026-04-05  4.50    ZQX-SENTINEL-7731-4
     5   2026-04-06  5.50    ZQX-SENTINEL-7731-5

   ✔ draft complete (csv) → jan.yml
     trial: 30 rows, 0 rejected, 30 distinct keys
   ```

   Enter takes the default everywhere, the engine step included: the engine list
   offers `csv`, the format that detection recognised. The `Memo` text is the verify script's marker, a made-up value
   it searches for to prove that no value reaches any output except this preview.
   `jan.yml` is ready for `validate` and `extract` (steps 3 and 4):

   ```yaml
   # drafted by portara draft on 2026-12-10
   version: 1
   pipeline: jan
   source:
     id: jan
     type: csv
     path: jan.csv
     options:
       delimiter: ;
     fields:
       Id:
         type: integer
       Date:
         type: date
         pattern: dd/MM/yyyy
       Amount:
         type: decimal
         decimalSeparator: ","
   key:
     fields:
       - Id
   ```

   To read every future export as well, answer the path question with a pattern such
   as `./statements/*.csv` instead of pressing Enter.

1. **Ask Portara what it sees.**

   ```bash
   portara detect ./data/jan.csv
   ```

   ```text
   # proposed source block (csv)
   source:
     id: <your-source-id>
     type: csv
     path: ./data/jan.csv
     options:
       delimiter: ","
       headerRow: 1
     fields:
       id:
         type: integer
       amount:
         type: decimal
     key:
       fields:
         - id

   findings:
     /options/encoding            "utf-8"  (confidence 1)
     /options/delimiter           ","  (confidence 1)
     /options/headerRow           1  (confidence 0.7)
     /fields/id/type              "integer"  (confidence 1)
     /fields/amount/type          "decimal"  (confidence 1)
     /key/fields                  ["id"]  (confidence 0.7)

   questions:
     /fields/date/pattern         every date fits more than one pattern  options: ["MM/dd/yyyy","dd/MM/yyyy"]
   ```

   Only columns that need a type are listed under `fields`. Every other column is
   read as text, so it needs no entry.

2. **Write the recipe.** Paste the proposal, give the source an `id`, and answer the
   questions yourself. Here the date pattern had two possible readings, so it is
   written out. The key may sit inside `source:` as proposed, or at the top level as
   below. Both give the same result.

   ```yaml
   version: 1
   pipeline: demo-orders
   source:
     id: demo
     type: csv
     path: ./data/*.csv
     fields:
       date: { type: date, pattern: dd/MM/yyyy }
       amount: { type: decimal, scale: 2 }
   key: { fields: [id] }
   ```

3. **Check it.**

   ```bash
   portara validate pipeline.yml
   ```

   ```text
   ✔ pipeline.yml: pipeline demo-orders (migration) csv:demo
   ```

4. **Extract.**

   ```bash
   portara extract pipeline.yml --out out.ndjson --cursor-file cursors.json
   ```

   ```text
   ✔ pipeline.yml: demo (csv) run 01M46E1YPFC9AGZZH2AW66G9C7
     demo  3 rows  1 batches → out.ndjson  cursor file-watermark [{"name":"data/jan.csv","size":70,"mtime":"2026-10-05T16:23:52.644Z","hash":"5a34e0aa…"}]
     total  3 rows  1 batches in 25ms  files 1 matched / 1 read / 0 skipped · rows 3 emitted / 0 rejected
   ```

5. **Run it again.** The file is in the bookmark, so nothing is read.

   ```text
     total  0 rows  1 batches in 32ms  files 1 matched / 0 read / 1 skipped · rows 0 emitted / 0 rejected
   ```

6. **Look at a few rows** in `out.ndjson` before relying on it. Check that dates and
   amounts look right and that the key you chose is unique.

For the reasoning behind each choice in step 2, see
[file-source-yaml.md](file-source-yaml.md).

### 7.2 A REST API

Start from [`examples/rest-generic.yml`](../../examples/rest-generic.yml).

```yaml
version: 1
pipeline: rest-generic
source:
  id: demo
  type: rest
  baseUrl: https://api.example.com
  auth: { strategy: bearer, token: '${env.API_TOKEN}' }
  pagination: { strategy: page, param: page, sizeParam: per_page, size: 100 }
  streams:
    - name: customers
      request: { path: /customers, query: { updated_since: '{{ window.from }}' } }
      records: '$.data[*]'
      keyFields: [id]
      window: { start: '2026-01-01', format: date-time }
incremental: { cursorField: updated_at, overlap: 1h }
```

```bash
API_TOKEN=... portara validate api.yml
API_TOKEN=... portara extract api.yml --out .portara/out --cursor-file .portara/cursors.json --json
```

Secrets never go in the recipe. Write `${env.NAME}` and set the variable when you
run the command. Inside `{ }` braces the reference must be quoted, as above.

While you are still adjusting the recipe, add `--cache replay` to work from the
responses already on disk without calling the API again.

### 7.3 Deal with rows that cannot be read

By default the first unreadable row stops the run, and nothing is marked as read:

```text
✖ pipeline.yml: 1 problem
  /  data/feb.csv row 3 column "date": not a date matching dd/MM/yyyy
```

To keep going and collect the bad rows instead, add two lines to the `source:`
block:

```yaml
  onError: reject
  maxRejects: 100
```

The good rows are written. Each bad row goes to
`.portara/rejects/<run id>/<stream>.ndjson` with the file, row, column, reason and
the original values. The report shows `"rejected": 1` and the path of the rejects
file. The file with rejects stays out of the bookmark, so after you correct it the
next run reads it again, and the receipt numbers stop the good rows from being
counted twice.

### 7.4 Start again from the beginning

Delete the cursor file, or run without `--cursor-file`. Every record is read again
and gets the same receipt number as before, so this is safe.

To reset everything, including caches and stored sign-ins, delete the `.portara/`
folder. You will have to run `portara auth` again for any source that needs a sign-in.

### 7.5 Run it on a schedule

Portara has no scheduler yet. Any scheduler works, because one command does the
whole job and reports through its exit code.

```bash
#!/usr/bin/env bash
cd ~/portara-jobs/orders || exit 2
node ~/portara/apps/cli/dist/bin.js extract orders.yml \
  --out "out/$(date +%F).ndjson" --cursor-file cursors.json --json > "reports/$(date +%F).json"
status=$?
[ "$status" -eq 4 ] && echo "Sign-in expired: run portara auth"
exit "$status"
```

Keep the cursor file and the `.portara/` folder somewhere that survives between
runs. If they are lost, the next run reads everything again. That is slower but
still correct.

To run the whole journey on a schedule, put the three commands one after the other in
a script and let it stop at the first one that fails:

```bash
#!/usr/bin/env bash
set -euo pipefail
cd ~/portara-jobs/orders
portara() { node ~/portara/apps/cli/dist/bin.js "$@"; }
portara extract   orders.yml --out out/orders.ndjson --cursor-file cursors.json --json
portara transform orders.yml --in out/orders.ndjson --out out/clean.ndjson --json
portara load      orders.yml --in out/clean.ndjson --json
```

```cron
15 06 * * * ~/portara-jobs/orders/sync.sh >> ~/portara-jobs/orders/sync.log 2>&1
```

A rerun is safe when the recipe's target uses `write: { mode: merge }`: the load is an
upsert on the receipt number ([7.13](#713-load-a-clean-file)). Exit `4` from the
extract means a sign-in has expired; a monitor on the exit code catches it.

### 7.6 A fixed-length file

A fixed-length file has no delimiter. Every field sits at the same characters of
every line. This example has a header line, two detail lines starting with `D`, and
a trailer line. Every line is 16 characters:

```text
HDR
D 0001 000001250
D 0002 000000300
TRL
```

1. **Ask Portara what it sees.**

   ```bash
   portara detect ./data/payments.txt
   ```

   ```text
   # proposed source block (flr)
   source:
     id: <your-source-id>
     type: flr
     path: ./data/payments.txt
     options:
       recordLength: 16
       columns:
         - name: c1
           start: 1
           length: 6
         - name: c2
           start: 8
           length: 9
     fields: {}
     key:
       fields:
         - c1

   findings:
     /options/encoding            "utf-8"  (confidence 1)
     /options/recordLength        16  (confidence 1)
     /options/columns             2  (confidence 0.5)
     /key/fields                  ["c1"]  (confidence 0.7)

   questions:
     /options/columns             a fixed-length file names no columns: rename c1, c2, … and split or merge columns where a cut is wrong (columns with no blank between them are not separated)
   ```

   Detect cuts only where every line is blank, so here it found two columns and
   called them `c1` and `c2`. It does not know which lines are data, so it leaves
   those out. A file whose columns have no blanks between them is not recognised as
   fixed-length on its own: run `portara detect ./data/payments.txt --type flr`.

2. **Write the recipe.** Name the columns from the layout document, split `c1` where
   the real columns are, skip the header and trailer, and keep only lines that start
   with `D`. `000001250` is 12.50: the amount has two implied decimals.

   ```yaml
   version: 1
   pipeline: payments
   source:
     id: payments
     type: flr
     path: ./data/payments.txt
     options:
       skipLines: 1
       skipFooterLines: 1
       include: { start: 1, length: 1, equals: D }
       columns:
         - { name: id, start: 3, length: 4 }
         - { name: amount, start: 8, length: 9 }
     fields: { amount: { type: decimal, impliedDecimals: 2 } }
   key: { fields: [id] }
   ```

3. **Check and extract.**

   ```bash
   portara validate payments.yml
   portara extract payments.yml --out payments.ndjson --cursor-file payments-cursors.json
   ```

   ```text
   ✔ payments.yml: pipeline payments (migration) flr:payments
   ✔ payments.yml: payments (flr) run 01M46E18Q0MXRGSP2YW75HCZG4
     payments  2 rows  1 batches → payments.ndjson  cursor file-watermark [{"name":"data/payments.txt","size":68,"mtime":"2026-10-05T16:23:16.748Z","hash":"98e397da…"}]
     total  2 rows  1 batches in 21ms  files 1 matched / 1 read / 0 skipped · rows 2 emitted / 0 rejected / 2 skipped
   ```

   The first row's record is `{"amount":"12.50","id":"0001"}`. The two lines the
   recipe set aside (header and trailer) are counted as `skipped`, not hidden.
   Run the same command again: the file is in the bookmark, so it reads 0 rows.

### 7.7 An XML file

```xml
<Orders><Order id="1"><Total>12.50</Total></Order><Order id="2"><Total>3.00</Total></Order></Orders>
```

1. **Ask Portara what it sees.**

   ```bash
   portara detect ./data/orders.xml
   ```

   ```text
   # proposed source block (xml)
   source:
     id: <your-source-id>
     type: xml
     path: ./data/orders.xml
     options:
       records: Orders/Order
     fields:
       "@id":
         type: integer
       Total:
         type: decimal
     key:
       fields:
         - "@id"

   findings:
     /options/records             "Orders/Order"  (confidence 1)
     /fields/@id/type             "integer"  (confidence 1)
     /fields/Total/type           "decimal"  (confidence 1)
     /key/fields                  ["@id"]  (confidence 0.7)

   questions: none
   ```

   `records` is the repeated element. `@id` is the `id` attribute of the record
   itself.

2. **Write the recipe.** This one also reshapes the record with a `fieldMap`, so the
   output has the names `orderId` and `total`. The key then names `orderId`.

   ```yaml
   version: 1
   pipeline: orders
   source:
     id: orders
     type: xml
     path: ./data/orders.xml
     options: { records: Orders/Order }
     fields: { Total: { type: decimal } }
     fieldMap: { orderId: "@id", total: Total }
   key: { fields: [orderId] }
   ```

3. **Check and extract.**

   ```text
   ✔ orders.yml: pipeline orders (migration) xml:orders
   ✔ orders.yml: orders (xml) run 01M46E19CDCSQVTJ8ZSKZW0JFR
     orders  2 rows  1 batches → orders.ndjson  cursor file-watermark [{"name":"data/orders.xml","size":100,"mtime":"2026-10-05T16:23:16.748Z","hash":"50778fcb…"}]
     total  2 rows  1 batches in 21ms  files 1 matched / 1 read / 0 skipped · rows 2 emitted / 0 rejected
   ```

   The first row's record is `{"orderId":"1","total":"12.50"}`.

### 7.8 A PDF table

Only PDFs with a text layer work: a scan is a picture, and Portara stops with a
message instead of guessing. This example is a small statement with a table. The
second row's description runs onto a second line.

1. **Ask Portara what it sees.** Nobody can write the column edges by hand.

   ```bash
   portara detect ./data/statement.pdf
   ```

   ```text
   # proposed source block (pdf)
   source:
     id: <your-source-id>
     type: pdf
     path: ./data/statement.pdf
     options:
       header:
         required:
           - Date
           - Description
           - Amount
       columns:
         - name: Date
           from: 38
           to: 96
         - name: Description
           from: 96
           to: 297
         - name: Amount
           from: 297
           to: 477
       rowAnchor: Date
     fields:
       Amount:
         type: decimal
     key:
       fields:
         - Description

   findings:
     /options/header/required     ["Date","Description","Amount"]  (confidence 0.8)
     /options/columns             3  (confidence 0.8)
     /options/rowAnchor           "Date"  (confidence 0.7)
     /fields/Amount/type          "decimal"  (confidence 1)
     /key/fields                  ["Description"]  (confidence 0.7)

   questions:
     /options/ignoreLines         list a pattern for every line inside the table that is not a row (page numbers, carried-forward balances); detection cannot tell them from rows
     /options/endBefore           if text follows the table on a page (totals, notes), give the pattern of its first line
     /fields/Date/pattern         every date fits more than one pattern  options: ["MM/dd/yyyy","dd/MM/yyyy"]
   ```

   The questions are the ones Portara cannot answer: which lines inside the table are
   not rows, and where the table ends. Answer them from the document itself.

2. **Write the recipe.** Copy the columns, then add the answers. The edges below are
   widened a little to leave room.

   ```yaml
   version: 1
   pipeline: statement
   source:
     id: statement
     type: pdf
     path: ./data/statement.pdf
     options:
       header: { required: [Date, Description, Amount] }
       columns:
         - { name: Date, from: 30, to: 95 }
         - { name: Description, from: 95, to: 400 }
         - { name: Amount, from: 400, to: 520 }
       rowAnchor: Date
     fields: { Amount: { type: decimal } }
   ```

3. **Check and extract.** For the first real file of a new layout, add
   `onError: reject` and compare the row count with the document.

   ```text
   ✔ statement.yml: pipeline statement (migration) pdf:statement
   ✔ statement.yml: statement (pdf) run 01M46E1A19Z84R1AHBFXRY4H5D
     statement  2 rows  1 batches → statement.ndjson  cursor file-watermark [{"name":"data/statement.pdf","size":976,"mtime":"2026-10-05T16:23:16.985Z","hash":"38812263…"}]
     total  2 rows  1 batches in 66ms  files 1 matched / 1 read / 0 skipped · rows 2 emitted / 0 rejected · pages 1 read / 0 without the header
   ```

   The first row's record is
   `{"Amount":"12.50","Date":"01/02/2026","Description":"SHOP ONE LONDON"}`: the line
   below it, which has no date, was joined to the row above.

### 7.9 Reshape a file with a field map

A `fieldMap` in the `source:` block decides which fields a record has, and what they
are called, before the receipt number is computed ([4.2](#42-source-file-engine-m2)
lists every operation). This export has a title block above the header, European
numbers, and money going out printed as a positive amount:

```text
Expenses, February 2026

Date;Description;Amount;Reference
01/02/2026;SHOP;12,50;R1
02/02/2026;CAFE;3,00;
```

```yaml
version: 1
pipeline: expenses
source:
  id: expenses
  type: csv
  path: ./data/expenses.csv
  options: { delimiter: ";", header: { required: [Date, Amount] } }
  fields:
    Date: { type: date, pattern: dd/MM/yyyy }
    Amount: { type: decimal, locale: el, scale: 2 }
  fieldMap:
    date: Date
    amount: { negate: Amount }
    currency: { const: EUR }
    description: Description
    reference: { from: Reference, optional: true }
```

`header` finds the header under the title block. `negate` flips the sign, because this
export prints an expense as a positive number. `const` adds a field the file does not
carry. `optional: true` lets through an export that has no `Reference` column at all;
here the column exists and is empty on the second row, so that row's `reference` is
`null`. The recipe has no `key:`, so the receipt number is computed from the full
content of the mapped record.

```bash
portara validate expenses.yml
portara extract expenses.yml --out expenses.ndjson --cursor-file cursors.json
```

```text
✔ expenses.yml: pipeline expenses (migration) csv:expenses
✔ expenses.yml: expenses (csv) run 01M9GQPAZRZKP78H5G60B8CRZ2
  expenses  2 rows  1 batches → expenses.ndjson  cursor file-watermark [{"name":"data/expenses.csv","size":106,"mtime":"2026-12-10T19:43:05.570Z","hash":"0710a77a…"}]
  total  2 rows  1 batches in 25ms  files 1 matched / 1 read / 0 skipped · rows 2 emitted / 0 rejected
```

The first row's record holds the mapped fields and nothing else:

```json
{"amount":"-12.50","currency":"EUR","date":"2026-02-01","description":"SHOP","reference":"R1"}
```

The file's own columns (`Date`, `Description`, `Amount`, `Reference`) are kept beside
it in `meta.raw`, for audit. A second extract without the cursor file gives the same
two receipt numbers, which is the check to make on any recipe: extract twice and
compare the keys.

A field map is written the same way for `xlsx`, `json`, `flr`, `xml` and `pdf`
sources, each with its own `options`. Fixed-length, XML and PDF have only been run on
files built by the tests (see the honest notes in section 2).

### 7.10 Write a recipe with an AI assistant or a script

`portara draft --json` never waits for a person. It prints the open questions and
stops; the answers go into a file; the next call reads it. Each call starts again from
the sample and the answers file, so whatever runs the loop needs to keep only that
file. The file is the 30-row `jan.csv` from step 0 of 7.1.

1. **Ask.** Without `--type` the first round asks only which engine reads the file
   (trimmed here to the first option):

   ```bash
   portara draft jan.csv --json
   ```

   ```json
   {
     "ok": true,
     "status": "needs-answers",
     "questions": [
       {
         "property": "/source/type",
         "message": "Which engine reads this source?",
         "kind": "choice",
         "options": [
           {
             "value": "csv",
             "label": "CSV files",
             "description": "Reads delimited text files with a declared encoding, header row and per-column types; infers the rest.",
             "interface": "file"
           }
         ],
         "required": true,
         "group": "engine",
         "default": "csv",
         "confidence": 0.9
       }
     ],
     "answered": 0,
     "pipeline": { "version": 1, "source": {} },
     "validation": { "ok": false }
   }
   ```

2. **Answer and ask again.** With `{ "/source/type": "csv" }` in `answers.json`,
   `portara draft jan.csv --answers answers.json --json` returns the remaining seven
   questions, each with its address, kind, default and options (shortened):

   ```text
   /pipeline                    text     default "jan"
   /source/id                   text     default "jan"
   /source/path                 text     default "jan.csv"
   /source/options/headerRow    number   default 1
   /key/fields                  columns  default ["Id"]   options Id, Date, Amount, Memo
   /source/fields/Date/pattern  choice   options MM/dd/yyyy, dd/MM/yyyy
   /source/fields/Amount        choice   options {"type":"decimal","decimalSeparator":","}
   ```

3. **Answer everything.**

   ```json
   {
     "/source/type": "csv",
     "/pipeline": "jan",
     "/source/id": "jan",
     "/source/path": "./jan.csv",
     "/source/options/headerRow": 1,
     "/key/fields": ["Id"],
     "/source/fields/Date/pattern": "dd/MM/yyyy",
     "/source/fields/Amount": { "type": "decimal", "decimalSeparator": "," }
   }
   ```

   ```bash
   portara draft jan.csv --answers answers.json --out jan.yml --json
   ```

   The report (the `pipeline` and `yaml` fields left out here) ends the loop:

   ```json
   {
     "ok": true,
     "engine": { "type": "csv", "interface": "file" },
     "answered": 7,
     "prefill": { "source": "detect", "notes": [] },
     "status": "complete",
     "questions": [],
     "validation": { "ok": true },
     "trial": { "rows": 30, "rejected": 0, "distinctKeys": 30, "rejects": [] },
     "out": "jan.yml"
   }
   ```

4. **Run it.** `portara validate jan.yml --json`, then
   `portara extract jan.yml --out jan.ndjson --json`.

The loop in five lines, for an assistant's instructions:

```text
1. portara draft <sample> [--type id] --json           → questions
2. write answers.json { "<pointer>": value, … }
3. portara draft <sample> --answers answers.json --out p.yml --json
4. until "status": "complete" (or "invalid" after 5 rounds → read validation.errors)
5. portara validate p.yml --json; portara extract p.yml --out x.ndjson --json
```

An answer is accepted at any address the engine allows, asked or not, so an assistant
can add an optional setting the interview did not ask about. A wrong answer comes back
as a question at the same address, with the reason. `null` turns down an optional
question, for example `"/incremental/cursorField": null` for an API read in full every
run. A secret is answered as `${env.NAME}`, naming the environment variable that
holds it (`"/source/auth/token": "${env.API_TOKEN}"`), never the value; a bare
`API_TOKEN` or anything else, at any address, is removed and asked again. For an
engine that comes from a plugin add `--type <id> --plugin <package>`. For an API, save one response first and use
`--type rest --sample-response resp.json`. Nothing in any report is a value from the
file. The full rules are in
[specs/draft-protocol.md](../../specs/draft-protocol.md).

### 7.11 Profile a source

`introspect` reads a sample of a source through its recipe and writes what the data
looks like, without copying it. Useful before choosing a key. Column names are copied
from the source; apart from them, it is safe to share with an assistant.

```bash
portara introspect jan.yml
```

```text
✔ profile of csv:jan (jan) — 1 stream(s)
  jan: 30 rows sampled, cursor file-watermark, candidate key Id | Memo
    field                        type        nulls  distinct  shapes
  KC Id                           number          0        30  99 9
   C Date                         string/date      0        11  9999-99-99
     Amount                       string/decimal      0        30  99.99 9.99
  K  Memo                         string          0        30  AAA-AAAAAAAA-9999-99 AAA-AAAAAAAA-9999-9
  written to /home/me/jobs/.portara/profiles/jan.json
```

`K` marks a field that could be the key (present in every row, never empty, never
repeated, and not an amount or a date); `C` one that could be the bookmark (a date in
every row, or a number that never goes down). `Id` is both. The shapes show the form of
the values, not the values: `99.99` is two digits, a point and two digits. The JSON
file adds per-field type counts and text lengths; its format is in
[specs/source-profile.md](../../specs/source-profile.md).

With `--samples 3` a second file, `.portara/profiles/jan.samples.json`, holds up to
three real values per field. Only your user can read it (mode `0600`), and Portara
never prints it.

### 7.12 Clean an extracted file

This walks through a small recipe: read a CSV export of expenses, then cast the amount,
put each payment in a category by the text of its description and give the category a
budget line. Make a folder with the recipe and a small file. One category has no budget
line, on purpose. (For every step and option, with an example of each, see
[7.14](#714-how-to-transform-every-step-with-an-example).)

```bash
mkdir demo && cd demo && mkdir expenses
cat > expenses/april.csv <<'EOF'
date,reference,amount,currency,description
2026-04-02,1001,"-12.5",EUR,TESCO STORES 114
2026-04-03,1002,-8.4,EUR,Uber trip
2026-04-03,1003,-15.99,EUR,NETFLIX.COM
2026-04-05,1004,-200,EUR,Lucky Casino
2026-04-06,1005,-3.2,EUR,Corner Cafe
EOF
cat > expenses.yml <<'EOF'
version: 1
pipeline: expenses
source:
  id: expenses
  type: csv
  path: ./expenses/*.csv
key: { fields: [reference] }
transforms:
  - map:
      reference: { cast: string }
      amount: { cast: decimal, scale: 2 }
  - rules:
      - when: "description|lower|contains('tesco')"
        set: { category: groceries }
      - when: "description|lower|contains('uber')"
        set: { category: transport }
      - when: "description|lower|contains('casino')"
        set: { category: gambling }
      - when: "description|lower|contains('netflix')"
        set: { category: subscriptions }
      - when: 'true'
        set: { category: other }
  - lookup:
      field: category
      into: budgetLine
      table:
        groceries: Living
        transport: Living
        subscriptions: Leisure
        other: Unbudgeted
      onMiss: fail
exceptions: { maxRowErrors: 50 }
EOF
```

Check the recipe, then extract:

```bash
portara validate expenses.yml
portara extract expenses.yml --out tx.ndjson
```

```text
✔ expenses.yml: pipeline expenses (migration) csv:expenses
✔ expenses.yml: expenses (csv) run 01M9GQQ6JMNY6A40MZ4WNJ8RJW
  expenses  5 rows  1 batches → tx.ndjson  cursor file-watermark [{"name":"expenses/april.csv","size":237,"mtime":"2026-12-10T19:43:38.833Z","hash":"0f3c9403…"}]
  total  5 rows  1 batches in 28ms  files 1 matched / 1 read / 0 skipped · rows 5 emitted / 0 rejected
```

`tx.ndjson` is the ledger. Every record carries its receipt number, and the amounts
are still the text from the file (`-12.5`). Now transform it:

```bash
portara transform expenses.yml --in tx.ndjson --out clean.ndjson
```

```text
✔ expenses.yml: expenses transform run 01M9GQQ76S821D0730X9Q6E6DB
  main  5 read → 4 ok · 1 failed · 0 dropped  1 batches → clean.ndjson
  steps  0:map 0 · 1:rules 0 · 2:lookup 1 failed
  failed → clean.failed.ndjson  cursor file-watermark [{"hash":"0f3c9403…","mtime":"2026-12-10T19:43:38.833Z","name":"expenses/april.csv","size":237}]  in 19ms
```

Five records in, four out, one failed, none dropped. The steps are numbered from 0 in
the order written, so `2:lookup` is the third step. The exit code is `0`. Here is a
clean record, shortened (the stamp is cut after its first three fields, and the file's
`header` line, which repeats the extract's, is left out):

```text
{"row":{"meta":{"batchId":"01M9GQQ6K110TMXSGEK1JGE0VZ","extractedAt":"2026-12-10T19:43:40.129Z","idempotencyKey":"be3724eb…", …},
        "payload":{"amount":"-12.50","budgetLine":"Living","category":"groceries","currency":"EUR","date":"2026-04-02","description":"TESCO STORES 114","reference":"1001"}},"type":"row"}
```

The amount is now `-12.50`, and `category` and `budgetLine` are new. The receipt number
`be3724eb…` is the one the extract gave. The failed record, from `clean.failed.ndjson`:

```text
{"failure":{"errorClass":"terminal","message":"lookup miss on category","row":{"meta":{… "idempotencyKey":"fd9fd93b…", "ordinal":3, …},"payload":{"amount":"-200.00","category":"gambling","currency":"EUR","date":"2026-04-05","description":"Lucky Casino","reference":"1004"}},"stepId":"2:lookup"},"type":"failed"}
```

It holds the record as it stood when the step failed (already cast, already
categorised), the step and the reason. `gambling` has no budget line in the recipe's
table, so `onMiss: fail` set it aside. To fix it, add the line to the table and
transform again.

For a machine, add `--json`. The report has `rows` (`read`, `ok`, `failed`,
`dropped`), `steps` (the same counts for each step), the `cursor` and `aborted`:

```text
  "rows": { "read": 5, "ok": 4, "failed": 1, "dropped": 0 },
  "steps": [ { "id": "0:map", "kind": "map", "in": 5, "ok": 5, "failed": 0, "dropped": 0 }, … ],
  "aborted": false,
```

Run the same command again and compare: `clean.ndjson` and `clean.failed.ndjson` are
byte-identical, because the transform adds nothing of its own.

**Without files in between.** `-` stands for the terminal, so the two commands can be
piped. The extract report goes to the error stream, so the pipe carries only the
ledger:

```bash
portara extract expenses.yml --out - 2>/dev/null | portara transform expenses.yml --in - --out piped.ndjson
```

**A mistake in the recipe** is caught before anything runs. With `cast: money` in
place of `cast: decimal`, `portara validate` prints:

```text
✖ bad.yml: 1 problem
  /transforms/0/map/amount/cast  must be equal to one of the allowed values: ["string","integer","number","decimal","boolean","date","datetime"]
```

and the exit code is `3`. An input that is not a complete ledger (no `end` line, so the
extract was cut short) is refused with exit `3` as well, and a file that does not exist
with exit `2`.

### 7.13 Load a clean file

This continues [7.12](#712-clean-an-extracted-file): the same `demo` folder, the same
`expenses.yml`, the same five-line file. The recipe so far says where the
data comes from and how to clean it. Add where it should go. A file target needs no
database, so you can follow along anywhere:

```bash
cat >> expenses.yml <<'EOF'
target:
  id: expenses-csv
  type: csv
  path: ./out/expenses.csv
  write: { mode: merge }
EOF
portara validate expenses.yml
```

```text
✔ expenses.yml: pipeline expenses (migration) csv:expenses → csv:expenses-csv
```

The recipe check now names both ends. Run the three commands (the first two are the
ones from 7.12):

```bash
portara extract   expenses.yml --out tx.ndjson
portara transform expenses.yml --in tx.ndjson --out clean.ndjson
portara load      expenses.yml --in clean.ndjson
```

```text
✔ expenses.yml: expenses load run 01M9GQQA9F77H9ZQRTD89XXR5R
  main  4 read → 4 written · 0 rejected  1 batches → csv ./out/expenses.csv (merge)
  failed → clean.load-failed.ndjson  cursor file-watermark [{"hash":"0f3c9403…","mtime":"2026-12-10T19:43:38.833Z","name":"expenses/april.csv","size":237}]  in 18ms
```

Four records in (the fifth, the casino payment, is in `clean.failed.ndjson` and never
reached the load), four written, none refused. `out/expenses.csv` is the table:

```text
_portara_key,amount,budgetLine,category,currency,date,description,reference
be3724ebedb15329…,-12.50,Living,groceries,EUR,2026-04-02,TESCO STORES 114,1001
08b524b0350a758f…,-8.40,Living,transport,EUR,2026-04-03,Uber trip,1002
70996d3d7b9ef239…,-15.99,Leisure,subscriptions,EUR,2026-04-03,NETFLIX.COM,1003
4efe68ef1851dd48…,-3.20,Unbudgeted,other,EUR,2026-04-06,Corner Cafe,1005
```

(Each key is cut here; the file has all 64 characters.) Load again:

```bash
portara load expenses.yml --in clean.ndjson
```

The report is the same, and `out/expenses.csv` is byte-identical: the second load
replaced the four rows with themselves. **Merge is the safe rerun.** After a crash,
after a source re-export that overlaps the last one, or when in doubt, run the load
again with `merge`.

**See what it would do first.** `--dry-run` writes nothing and prints the plan:

```bash
portara load expenses.yml --in clean.ndjson --dry-run
```

```text
✔ expenses.yml: expenses load run 01M9GQQBP22CH4QP4N2KRF9PWX (dry run — nothing written)
  main  4 read → 0 written · 0 rejected  0 batches → csv ./out/expenses.csv (merge)
  cursor file-watermark [{"hash":"0f3c9403…","mtime":"2026-12-10T19:43:38.833Z","name":"expenses/april.csv","size":237}]  in 21ms
```

For a file target there is no SQL, so the plan has no statements. For a database it
lists them; see below.

**For a machine,** add `--json`. The report ends with:

```text
  "mode": "merge",
  "ddl": { "createTable": false, "addColumns": [], "alterColumns": [], "extraColumns": [], "statements": [] },
  "rows": { "read": 4, "written": 4, "rejected": 0 },
  "batches": 1,
  "aborted": false,
  "dryRun": false,
```

**Or in one line,** `-` stands for the terminal on both sides, so the commands pipe; the
extract report goes to the error stream, so the pipe carries only the ledger:

```bash
portara extract expenses.yml --out - 2>/dev/null \
  | portara transform expenses.yml --in - --out piped.ndjson
portara load expenses.yml --in piped.ndjson
```

#### The `target:` block, for all five types

The block has a type, the type's own options, a write mode and (for databases) a DDL
policy. `portara connectors list --json` shows every option with its description.

```yaml
# A Postgres table
target:
  id: warehouse
  type: postgres
  connection: ${env.PORTARA_PG_URL}      # postgres://user:pw@host:5432/db
  table: public.expenses                 # schema-qualified, or just the name
  write: { mode: merge }
  ddl: managed
```

```yaml
# A MySQL table
target:
  id: warehouse
  type: mysql
  connection: ${env.PORTARA_MYSQL_URL}   # mysql://user:pw@host:3306/db  (query parameters are refused)
  table: expenses
  write: { mode: merge }
  ddl: managed
```

```yaml
# Files: one option each; parent folders are created. Pick one of these per recipe.
target: { id: out, type: ndjson, path: ./out/expenses.ndjson, write: { mode: merge } }
target: { id: out, type: csv,    path: ./out/expenses.csv,    write: { mode: merge } }
target: { id: out, type: json,   path: ./out/expenses.json,   write: { mode: replace } }
```

A recipe has one `target:`; the three lines are alternatives. In a `{ }` one-liner an
environment reference needs quotes, as everywhere: `{ connection: "${env.PORTARA_PG_URL}" }`.
`examples/csv-to-postgres.yml` is a whole recipe that ends in a Postgres block.

**Write modes.**

| Mode | What it does | Use it for |
| --- | --- | --- |
| `merge` (the default) | Upserts on `_portara_key`, the receipt number. A record already there is replaced. With `keys: [col, …]` it upserts on those columns instead (a SQL table then gets a unique index on them, created for you; a file target refuses any other `keys` with exit `3`; the message says to use the default). It is one or the other: `_portara_key` is not a column of your data, so listing it **alongside** your own columns is refused with exit `3` before anything is read | Every normal load, and every rerun |
| `append` | Adds rows without looking. On a SQL table a repeated receipt number is refused row by row (it lands in the failed file). On a file target a repeat is **not** detected | A log you know cannot repeat. `json` has no append |
| `replace` | The target holds exactly this load afterwards. A SQL table is emptied and refilled in one transaction; a file is swapped in whole at the end. If the load stops early the old data stays | A full reload of a small table |

A load that stops because of `--max-row-errors` rolls `replace` back. For `merge` and
`append` the rows already written stay: rerunning with `merge` replaces them with
themselves, and a rerun with `append` turns them into rejected rows.

**Merging on your own columns.** With `keys: [col, …]` the table carries two things that
enforce uniqueness: the unique index on those columns, and the primary key on the receipt
number that every Portara table has. The two engines settle a clash between them
differently, and the difference is left in the open rather than smoothed over. Take a
record whose receipt number already exists but whose key column is new — the identity
fields the receipt number is built from are unchanged, while the key column itself was
corrected upstream. MySQL updates the existing row, because its upsert reacts to any
uniqueness clash. Postgres was told to watch the key columns only, finds no clash there,
tries to insert, trips over the primary key, and the row lands in the failed file.
MySQL's answer is the more useful one, but Postgres cannot be made to match: its syntax
needs one named set of columns to watch and has no way to say "either of these". Merging
on `_portara_key`, the default, is unaffected — there is only one key to clash with.

**A half-written file target.** A run killed mid-write can leave a file target whose
last record is only half there. Loading onto it stops with exit `3` naming the file and
the line, before a row is processed, rather than failing somewhere inside the load:
remove the file, or load it with `write.mode: replace`. A file whose last record is
whole but which simply has no final newline — some tools write them that way — is
appended to normally; Portara adds the newline first, so two records are never fused
into one.

**Managed DDL.** With `ddl: managed` (the default) the engine creates the table from the
stream's description, adds a column when the data gains one and widens a column when the
values need it (whole number, then decimal number, then text). It never drops a column:
one the table has and the stream does not is only reported as `extraColumns`, and the
file targets keep it too — a `replace` into an existing CSV rewrites the rows and leaves
the column in place, with an empty cell in each new row. It narrows a column in exactly
one case: merging on a MySQL column that is still an unbounded `text` type, which MySQL
will not index, so it is changed to `varchar(255)` — the type a table Portara creates
uses for a merge key from the start. If a value is already too long for that, MySQL
refuses the change and the load stops. Run `--dry-run` against a database first: the
report lists the exact statements, and the real load then runs those and no others.

```bash
export PORTARA_PG_URL=postgres://postgres:pw@127.0.0.1:5432/portara
portara load my-pipeline.yml --in clean.ndjson --dry-run
portara load my-pipeline.yml --in clean.ndjson
```

The first prints the `CREATE TABLE …` it would run and writes nothing; the second runs
it and loads. Point these at a database you can afford to experiment on. The
repository's proof, `scripts/verify-m5.sh`, does exactly this against a throwaway
Postgres (a `postgres:16` container it starts, or any scratch database named in
`PORTARA_VERIFY_PG_URL`): it extracts, transforms and loads a made-up orders export (the quickstart recipe) twice over an
overlapping window and checks that the row count is stable and no receipt number
appears twice, that a repeated append is refused row by row, that a dry-run against the
loaded table plans nothing, and that a file target is byte-identical after a `replace`
rerun. `ddl: none` means the engine may not change the table: if the dry-run lists any
statement at all, even only a missing index, the load stops with exit `3` and tells you
what is pending.

**The failed file.** A row the target refuses is not an error for the run. It goes to
the load's failed file (`--failed`, default `<in>.load-failed.ndjson`), in the same
format as the transform's: a `failed` line holding the record, `stepId` `load`, an
`errorClass` and the database's reason. `rejected` in the report counts them, and the
exit code stays `0`. The file is always written (with only its framing lines,
as in the run above, when nothing was refused). Set `exceptions: { maxRowErrors: n }` or
`--max-row-errors n` to stop a run that is producing too many: past `n` the run ends with
exit `1`, `aborted: true` in the report, and no `end` line in the failed file. Nothing is
lost either way: the clean file is the source of truth, and the failed file lists what
to look at. An abort rolls the target back; if that rollback itself fails — a dropped
connection, say — the report still tells you about the row errors that stopped the run
and adds `rollbackError`, because the row errors are the diagnosis you need and the
target may now hold part of the load.

`errorClass` tells you what to do. `terminal` means the row itself is wrong for this
table (a value too long for its column, a null in a required column, a repeated receipt
number under `append`): fix the data upstream and load again. `retryable` means the row
may be fine later, as with a foreign key below.

**Tables that point at each other (foreign keys).** There is no switch that turns
foreign-key checking off. A child row whose parent has not been loaded yet is rejected as
`retryable`, and the run continues. So: load the parent table first, then the children. If
a child was rejected because its parent arrived later (or arrives in the next export),
rerun the child's load with `merge` once the parent is there. The rerun replaces the
rows that went in with themselves and sweeps in the ones that were refused. Because
`merge` is a true upsert, this is always safe. The command is the same load again,
with the same clean file:

```bash
portara load my-pipeline.yml --in clean.ndjson     # write: { mode: merge }
```

The rerun rewrites `clean.load-failed.ndjson`; keep a copy first if you want to compare.

**Exit codes of `portara load`.** `0` finished, even with rejected rows. `1` the run
stopped. `2` a file cannot be opened or written:

```text
✖ expenses.yml: 1 problem
  /  cannot read nope.ndjson: ENOENT: no such file or directory, stat 'nope.ndjson'
```

`3` something in the recipe, the target or the input is invalid. With `type: sqlite`,
for example:

```text
✖ bad.yml: 1 problem
  /target/type  no registered destination "sqlite"; load cannot run without it. If it comes from a package, add it under plugins:
```

**For development.** The database tests in `packages/connector-sql` start throwaway
Postgres 16 and MySQL 8 containers (testcontainers) and need Docker. Without Docker they
are skipped with a loud notice, never silently passed. The file destinations and the
loop itself are tested without any container.

### 7.14 How to transform: every step, with an example

[7.12](#712-clean-an-extracted-file) runs three steps on a small file. This section is
the reference behind it: every step the `transforms:` block can hold, every option of
each step, what the record looks like after it, and how it fails. The recipe is
[`examples/transform-every-step.yml`](../../examples/transform-every-step.yml); the
output below is from a real run of it.

Two things hold for every step. The steps run **in the order written**, each one on the
records that passed the one before, and the step ids in a report count from `0` in
that order. And a step changes a record's content only: the receipt number and the
rest of the stamp are **never** touched (section [4.8](#48-where-transformation-takes-place)).

#### The example folder

A CSV export of expenses in Greek number format, with one record of zero amount, one
for a casino, one with no description and one refund; a two-column lookup file; and a
script.

```bash
mkdir demo-steps && cd demo-steps && mkdir expenses tables steps
cp ../examples/transform-every-step.yml .
cat > expenses/april.csv <<'EOF'
Date,Ref,Amount,Description,Note
02/04/2026,1001,"-12,50",TESCO STORES 114,
03/04/2026,1002,"-8,40",Uber trip,
03/04/2026,1003,"-15,99",NETFLIX.COM,
05/04/2026,1004,"-200,00",Lucky Casino,
06/04/2026,1005,"0,00",Corner Cafe,fee waived
07/04/2026,1006,"1.000,00",Acme Ltd,refund april
08/04/2026,1007,"-3,20",,paid in cash
EOF
cat > tables/categories.csv <<'EOF'
description,category
TESCO STORES 114,groceries
NETFLIX.COM,subscriptions
EOF
cat > steps/flag-missing-description.mjs <<'EOF'
// Fails a record with no description and counts the words of the others.
// Same input, same output: no clock, no random numbers, no network.
export async function apply(rows) {
  const ok = []
  const failed = []
  for (const r of rows) {
    const description = r.payload.description
    if (typeof description !== 'string' || description.trim() === '') {
      failed.push({ row: r, errorClass: 'terminal', message: 'description is missing' })
      continue
    }
    ok.push({ ...r, payload: { ...r.payload, descriptionWords: description.trim().split(/\s+/).length } })
  }
  return { ok, failed }
}
EOF
```

The recipe's `transforms:` block, step by step (the comments are in the example file):

```yaml
transforms:
  - map:
      reference: { from: Ref, cast: string }
      bookedOn: { from: Date, cast: date, pattern: dd/MM/yyyy }
      amount: { from: Amount, cast: decimal, locale: el, scale: 2 }
      description: { from: Description }
      note: { from: Note, default: '' }
      isRefund: { expression: "Note|lower|contains('refund')" }
  - filter: 'number(amount) != 0'
  - derive:
      isDebit: 'number(amount) < 0'
      absAmount: 'abs(number(amount))'
      descriptionKey: 'description|trim|upper'
  - lookup:
      field: descriptionKey
      into: category
      file: ./tables/categories.csv
      columns: { key: description, value: category }
      onMiss: keep
  - rules:
      - when: 'category != null'
        set: { source: table }
      - when: "description|lower|contains('uber')"
        set: { category: transport, source: rule }
      - when: "description|lower|contains('casino')"
        set: { category: gambling, source: rule }
      - when: 'number(amount) > 0'
        set: { category: income, source: rule }
      - when: 'true'
        set: { category: other, source: rule }
  - lookup:
      field: category
      into: budgetLine
      table:
        groceries: Living
        transport: Living
        subscriptions: Leisure
        income: Income
        other: Unbudgeted
      onMiss: fail
  - script: ./steps/flag-missing-description.mjs
exceptions: { maxRowErrors: 50 }
```

After `portara extract transform-every-step.yml --out tx.ndjson`, the first record's
content in the ledger is exactly the file's row, every cell as text and the empty cell
as `null`:

```text
{"Amount":"-12,50","Date":"02/04/2026","Description":"TESCO STORES 114","Note":null,"Ref":"1001"}
```

#### Expressions

`filter`, `derive`, the `expression` option of `map` and the `when` of a rule take an
**expression**: a short formula over the record, written as a string. Quote it in YAML
(`'…'` or `"…"`); use double quotes outside when the expression holds single quotes
inside.

| You write | Meaning |
| --- | --- |
| `amount`, `description` | A field of the record, by name |
| `payload['Amount GBP']` | A field whose name has spaces or punctuation |
| `meta.streamId` | A field of the stamp, read only (`meta.idempotencyKey`, `meta.ordinal`, …) |
| `'tesco'`, `12`, `true`, `null` | A text, a number, a truth value, nothing |
| `+ - * /`, `== != < > <= >=`, `&& \|\| !` | Arithmetic, comparison, and / or / not |
| `cond ? a : b` | If `cond` then `a` else `b` |
| `description\|lower\|contains('tesco')` | Helpers chained with `\|`: each takes the value on its left |
| `lower(description)` | The same helper written as a function |

The helpers, and nothing else, are reachable:

| Helper | Gives |
| --- | --- |
| `lower`, `upper`, `trim` | The text in lower case, upper case, without surrounding blanks |
| `length` | The length of a text or a list |
| `number` | The value as a number (`'-12.30'` → `-12.3`); nothing if it is not one |
| `abs` | The number without its sign |
| `contains(x)` | Whether the text contains `x` (or a list contains `x`) |
| `startsWith(x)`, `endsWith(x)` | Whether the text starts or ends with `x` |
| `matches(pattern)`, `matches(pattern, 'i')` | Whether the text matches a regular expression; `'i'` ignores case and is the only flag allowed |

**Nothing is a value.** A field that is not in the record is nothing; a helper applied
to nothing gives nothing; arithmetic with nothing gives nothing; a division by zero
gives nothing. What nothing becomes depends on the step: `null` in `map` and `derive`
(then a `default` applies), "drop" in `filter`, "no match" in `rules`. That is why
`isRefund` is `null` for the records whose `Note` cell was empty, and `true` or `false`
for the others, in the output below. To get `false` throughout, write
`Note != null && Note|lower|contains('refund')`.

**No methods, no objects.** `email.split('@')` is not an expression; use the helpers.
The names `__proto__`, `constructor` and `prototype` are refused when the recipe is
compiled, before any record runs, with exit `3`:

```text
✖ bad-expr.yml: 1 problem
  /transforms/1/filter  expression uses a forbidden identifier
```

`portara validate` checks the shape of every step but does not compile expressions; a
syntax error in one is reported by `portara transform` the same way, before any record
runs.

#### `map`: rename, cast, default, compute

Each key under `map` is an **output** field; its value says how to build it. Every
entry reads the record **as it was when the step started**, so entries cannot see each
other, a swap of two fields works, and a source column that was renamed away is
removed once. Fields not named in the map pass through unchanged.

| Option | What it does |
| --- | --- |
| `from` | The field to read. Default: the output field's own name (so `amount: { cast: decimal }` casts `amount` in place) |
| `cast` | Convert the value: `string`, `integer`, `number`, `decimal`, `boolean`, `date` or `datetime`. A value that cannot be converted **fails the record**, even when a `default` is given |
| `default` | Used when the field is missing or `null`. Not used for `0`, `false` or an empty text: those are values |
| `expression` | Compute the value instead of reading a field. Cannot be combined with `from` or `cast`. Nothing becomes `null`, then `default` applies |
| `pattern` | For `cast: date` and `cast: datetime`: how the text is written, with `yyyy`, `yy`, `MM`, `M`, `MMM` (`Jan`), `dd`, `d`, `HH`, `mm`, `ss`, `SSS`; other characters are literal. Without a pattern only ISO text (`2026-04-02`, `2026-04-02T10:30:00Z`) is accepted |
| `timezone` | For `cast: datetime`: the IANA zone (`Europe/Athens`) of a text that carries no offset. Default `UTC` |
| `locale` | For `cast: decimal`: `en` (`1,234.50`), `de` and `el` (`1.234,50`), `fr` (`1 234,50`) |
| `decimalSeparator`, `groupSeparator` | The two separators spelled out, overriding `locale` |
| `scale` | For `cast: decimal`: exactly this many decimals in the output, rounded half away from zero |
| `impliedDecimals` | For `cast: decimal`: the text is a whole number whose last *n* digits are decimals (`000123` with `2` → `1.23`), as fixed-length files write amounts |

What each cast produces, and what it accepts:

| Cast | Output | Accepts |
| --- | --- | --- |
| `string` | Text | Any text, number or truth value; not an object or a list |
| `integer` | A whole number | A whole number, or text of one (`'+42'`), within JavaScript's safe range |
| `number` | A number | A number or the text of one (`'1.5'`); not an empty text |
| `decimal` | Text with a fixed number of decimals (`"-12.50"`), the form money keeps exactly | A number, or text in the locale's format |
| `boolean` | `true` or `false` | A truth value, or the text `true`, `yes`, `y`, `1`, `false`, `no`, `n`, `0`, any case, blanks around allowed |
| `date` | `yyyy-MM-dd` | ISO text, or text matching `pattern` |
| `datetime` | ISO instant in UTC (`2026-01-31T10:30:00.000Z`) | ISO text, or text matching `pattern`, read in `timezone` |

Use `decimal` for money and `number` for things you will do arithmetic on in an
expression (or wrap the decimal text in `number(...)`, as the example does).

In the example, `amount: { from: Amount, cast: decimal, locale: el, scale: 2 }` turns
`"-12,50"` into `"-12.50"` and `"1.000,00"` into `"1000.00"`; `bookedOn` turns
`02/04/2026` into `2026-04-02`; `note` replaces the `null` of an empty cell with `''`;
and `reference` keeps the reference as text so that a later load does not make it
a number column. A cast that cannot read its value fails the record with a message
that names the field and the cast, never the value: `cast failed: amount is not a
decimal`.

Two more shapes worth knowing:

```yaml
- map:
    amount: { cast: decimal, scale: 2 } # in place: from defaults to the field itself
    country: { default: GR }            # add a field with a fixed value when absent
    postedAt: { from: Posted, cast: datetime, pattern: 'dd/MM/yyyy HH:mm', timezone: Europe/Athens }
    cents: { from: AmountCents, cast: decimal, impliedDecimals: 2, scale: 2 }
    emailLower: { expression: "email != null ? email|lower : null" }
```

#### `filter`: keep some records, drop the rest

The value is one expression. A record is **kept** when it is true, and **dropped**
when it is false or nothing. A dropped record is not a failure: it is counted as
`dropped` in the report and appears in neither output file. An expression that cannot
run (for example `matches` with a flag other than `i`) fails the record instead.

```yaml
- filter: 'number(amount) != 0'          # the example: drop zero-amount lines
- filter: "status != 'DELETED'"
- filter: "status == 'shipped' && date >= '2026-01-01'"
- filter: 'meta.streamId == "orders"'
```

In the example the `0,00` fee-waived line is the one dropped (`1:filter 1 dropped`
below).

#### `derive`: add computed fields

Each key is a new field; the value is an expression. As in `map`, every expression
reads the record as it was before the step, so one derived field cannot use another
from the same step (put it in a second `derive`). A derived field may overwrite an
existing one. Nothing becomes `null`. An expression that cannot run fails the record.

```yaml
- derive:
    isDebit: 'number(amount) < 0'
    absAmount: 'abs(number(amount))'
    descriptionKey: 'description|trim|upper'      # a normalised key for an exact-match lookup
    label: "description + ' (' + currency + ')'"
    bucket: "number(amount) < -100 ? 'large' : 'small'"
```

`derive` and `map` with `expression` do the same thing; `derive` is for adding fields,
`map` for when you also rename, cast or default in the same step.

#### `lookup`: a value from a table

Replaces a field, or fills another, by looking its value up in a table. The match is
**exact** and case-sensitive, on the value as text, so normalise first (the
`descriptionKey` above) and look up the normalised field. A `null` or missing field is a
miss.

| Option | What it does |
| --- | --- |
| `field` | The field whose value is looked up. Required |
| `into` | The field that receives the result. Default: `field` itself, overwritten |
| `table` | The table written inline: `{ key: value, … }`. Values may be text, numbers or truth values |
| `file` | A CSV file, relative to the recipe. Exactly one of `table` and `file` |
| `columns` | `{ key: <column>, value: <column> }`: which columns of the file to use. Without it the file must have exactly two columns, key then value |
| `onMiss` | When the key is not in the table: `keep` the record unchanged (default), set `into` to `null`, or `fail` the record |
| `default` | The value to put in `into` on a miss. Wins over `onMiss` |

The file is read once, when the recipe is compiled. A BOM and quoted commas are fine;
values from a file are always text. A **duplicate key** in the file is a recipe error,
reported with the key and the line, not silently "last one wins". A file that cannot be
read, or a `columns` name that is not in its header, is reported the same way, with
exit `3`, before any record runs.

```yaml
# From a file, filling a new field; a miss leaves the record alone for the rules step
- lookup: { field: descriptionKey, into: category, file: ./tables/categories.csv, columns: { key: description, value: category }, onMiss: keep }
# Inline, overwriting the field itself, with a fallback value
- lookup: { field: currency, table: { EUR: '€', GBP: '£' }, default: '?' }
# Inline, failing the record when the entry is missing
- lookup: { field: category, into: budgetLine, table: { groceries: Living, other: Unbudgeted }, onMiss: fail }
# Set null on a miss so a later filter can find the gaps
- lookup: { field: customerId, into: owner, file: ./tables/owners.csv, onMiss: 'null' }
```

(`'null'` is quoted because an unquoted `null` in YAML is the absence of a value.)

#### `rules`: the first matching rule sets fields

An ordered list of `when` / `set`. For each record the rules are tried **in order**;
the first whose `when` is true sets its fields and the rest are skipped. No match
leaves the record unchanged. `set` holds fixed values only (text, numbers, truth
values), not expressions: compute first with `derive`, then choose with `rules`. A
`when` that cannot run fails the record, naming the rule by its position
(`rules[2] failed`).

Two patterns the example uses: a **guard** rule first (`category != null`) so that
what the lookup already set is not overwritten, and a **catch-all** last
(`when: 'true'`) so that every record gets a category.

```yaml
- rules:
    - when: 'category != null'
      set: { source: table }
    - when: "description|lower|contains('uber')"
      set: { category: transport, source: rule }
    - when: "description|matches('^(lidl|sklavenitis|ab vas)', 'i')"
      set: { category: groceries, source: rule }
    - when: 'number(amount) > 0'
      set: { category: income, source: rule }
    - when: 'true'
      set: { category: other, source: rule }
```

The same list can live in its own file, a YAML list of `when` / `set` at the top level,
named by a path relative to the recipe. That keeps a long list of rules out of the
recipe and lets several recipes share it:

```yaml
- rules: ./rules/categories.yml
```

```yaml
# rules/categories.yml
- when: 'category != null'
  set: { source: table }
- when: "description|lower|contains('uber')"
  set: { category: transport, source: rule }
- when: 'true'
  set: { category: other, source: rule }
```

A rules file that is not a list, or a rule without `when` or `set`, is a recipe error
with exit `3` before any record runs.

#### `script`: your own JavaScript

For what the steps above cannot say: a split of one record into fields the file engine
could not see, a calculation across records of a batch, a removal of exact repeats. The
value is the path of an ES module, relative to the recipe, that exports
`apply(rows, ctx)` and returns `{ ok, failed }`.

- `rows` is the batch as a list of `{ meta, payload }`; `ctx` gives `runId`,
  `sourceId`, `workDir`, a `logger` and `now()`, which a script should not use.
- `ok` holds the records to keep, each with the **same `meta`** it came in with and any
  `payload` you like. A record left out of both lists is dropped and counted.
- `failed` holds `{ row, errorClass, message }` entries for records to set aside;
  `errorClass` is `terminal` unless you say `retryable`, and the engine fills in the
  step id.
- A script that **throws** stops the whole run with exit `1`. To fail one record,
  return it in `failed`.
- A script that returns a record whose `meta` differs from the input, a record that
  was not in the input, or the same input record twice, stops the run with a contract
  error, because a destination merging on the receipt number would end up wrong.
- Be **deterministic**: no clock, no random numbers, no network, no reads of files that
  change. The promise that a second run is byte-identical depends on it, and the engine
  cannot check this for you.

```yaml
- script: ./steps/flag-missing-description.mjs
```

Four complete scripts, one per use case, and the rules for writing your own are in
[7.15](#715-scripting-a-transform-step). The example script, shown in full above, fails
a record with no description and adds a `descriptionWords` count to the others. A second common shape removes exact repeats within
a batch by receipt number and returns the rest untouched:

```javascript
export async function apply(rows) {
  const seen = new Set()
  const ok = []
  for (const r of rows) {
    if (seen.has(r.meta.idempotencyKey)) continue
    seen.add(r.meta.idempotencyKey)
    ok.push(r)
  }
  return { ok, failed: [] }
}
```

#### Run it

```bash
portara validate transform-every-step.yml
portara extract transform-every-step.yml --out tx.ndjson
portara transform transform-every-step.yml --in tx.ndjson --out clean.ndjson
```

```text
✔ transform-every-step.yml: every-step transform run 01M9GS7BMH9JRDFTCHCDVE7GAM
  main  7 read → 4 ok · 2 failed · 1 dropped  1 batches → clean.ndjson
  steps  0:map 0 · 1:filter 1 dropped · 2:derive 0 · 3:lookup 0 · 4:rules 0 · 5:lookup 1 failed · 6:script 1 failed
  failed → clean.failed.ndjson  cursor file-watermark [{"hash":"5d93ba…","mtime":"2026-12-10T20:09:49.526Z","name":"expenses/april.csv","size":322}]  in 23ms
```

Seven records in: four clean, two failed, one dropped, and the `steps` line says where.
The exit code is `0`. The four clean records, with the stamp cut to its receipt number
and position (the original columns `Amount`, `Date`, `Description`, `Note` and `Ref` are
gone because the map renamed them away):

```text
{"meta":{"idempotencyKey":"be3724eb…","ordinal":0},"payload":{"absAmount":12.5,"amount":"-12.50","bookedOn":"2026-04-02","budgetLine":"Living","category":"groceries","description":"TESCO STORES 114","descriptionKey":"TESCO STORES 114","descriptionWords":3,"isDebit":true,"isRefund":null,"note":"","reference":"1001","source":"table"}}
{"meta":{"idempotencyKey":"08b524b0…","ordinal":1},"payload":{"absAmount":8.4,"amount":"-8.40","bookedOn":"2026-04-03","budgetLine":"Living","category":"transport","description":"Uber trip","descriptionKey":"UBER TRIP","descriptionWords":2,"isDebit":true,"isRefund":null,"note":"","reference":"1002","source":"rule"}}
{"meta":{"idempotencyKey":"70996d3d…","ordinal":2},"payload":{"absAmount":15.99,"amount":"-15.99","bookedOn":"2026-04-03","budgetLine":"Leisure","category":"subscriptions","description":"NETFLIX.COM","descriptionKey":"NETFLIX.COM","descriptionWords":1,"isDebit":true,"isRefund":null,"note":"","reference":"1003","source":"table"}}
{"meta":{"idempotencyKey":"ceda3435…","ordinal":5},"payload":{"absAmount":1000,"amount":"1000.00","bookedOn":"2026-04-07","budgetLine":"Income","category":"income","description":"Acme Ltd","descriptionKey":"ACME LTD","descriptionWords":2,"isDebit":false,"isRefund":true,"note":"refund april","reference":"1006","source":"rule"}}
```

Tesco and Netflix got their category from the file (`source: table`); Uber and the
refund from a rule. Position `4`, the zero line, is missing because `filter` dropped
it. The two failed records, from `clean.failed.ndjson`, each as it stood when its step
refused it:

```text
{"errorClass":"terminal","message":"lookup miss on category","row":{"meta":{"idempotencyKey":"fd9fd93b…","ordinal":3},"payload":{"absAmount":200,"amount":"-200.00","bookedOn":"2026-04-05","category":"gambling","description":"Lucky Casino","descriptionKey":"LUCKY CASINO","isDebit":true,"isRefund":null,"note":"","reference":"1004","source":"rule"}},"stepId":"5:lookup"}
{"errorClass":"terminal","message":"description is missing","row":{"meta":{"idempotencyKey":"98fb0e0c…","ordinal":6},"payload":{"absAmount":3.2,"amount":"-3.20","bookedOn":"2026-04-08","budgetLine":"Unbudgeted","category":"other","description":null,"descriptionKey":null,"isDebit":true,"isRefund":false,"note":"paid in cash","reference":"1007","source":"rule"}},"stepId":"6:script"}
```

The casino line has a category but no budget line, so the second lookup with
`onMiss: fail` set it aside at step `5`. The line with no description passed every built-in
step (the lookup on `null` was a miss, the catch-all rule made it `other`, the table
gave `Unbudgeted`) and the script set it aside at step `6`. To accept them, add
`gambling` to the table, or change the script, and run the transform again: the
receipt numbers do not change, so a later `merge` load replaces nothing by mistake.

With `--json` the report carries the same counts per step and `"aborted": false`; the
tail of it, shortened:

```text
    { "id": "6:script", "kind": "script", "in": 5, "ok": 4, "failed": 1, "dropped": 0 }
  ],
  "cursor": { "kind": "file-watermark", "value": [ { "hash": "5d93ba…", "mtime": "2026-12-10T20:09:49.526Z", "name": "expenses/april.csv", "size": 322 } ] },
  "aborted": false,
  "durationMs": 23
```

Run the transform a second time into another file and compare: the two clean files are
byte-identical.

#### Mistakes caught before any record runs

`portara validate` checks every step against the step catalog and points at the line:

```text
✖ bad-combo.yml: 1 problem
  /transforms/0/map/isRefund/expression  expression cannot be combined with from or cast
```

`portara transform` then compiles the steps before reading the ledger, and reports the
same way, with exit `3`: a forbidden or malformed expression, a lookup file it cannot
read or with a duplicate key, a rules file that is not a list, a script without
`apply`. Only after that does it touch a record.

#### A checklist for writing a `transforms:` block

1. **Decide what belongs before the key.** Which columns make a record the same record
   is the `fieldMap`'s job, or a profile's. Everything here runs after the receipt
   number exists and must not try to change identity.
2. **Cast first.** One `map` at the top: money to `decimal` with a `scale`, dates to
   `date` with the file's `pattern`, references to `string`. The file engine delivers
   text; the casts are where it becomes typed, and where a bad value fails loudly.
3. **Drop, then derive.** A `filter` early keeps the later steps small. Derive the
   normalised keys (`description|trim|upper`) the lookups will match on.
4. **Look up the exact, rule the fuzzy.** A `lookup` file for descriptions you know
   by their exact text, `onMiss: keep`; then `rules` with `contains` and `matches` for the
   rest, a guard first and a catch-all last.
5. **Fail what must not pass.** `onMiss: fail` on the lookup that decides a required
   field, so a gap goes to the failed file instead of into the target. Set
   `exceptions.maxRowErrors` so a broken file stops the run.
6. **Script last, and only if needed.** Keep it deterministic, return the input
   records with their `meta` untouched, and fail records by returning them.
7. **Run it twice.** `portara validate`, then `portara transform` on a small ledger,
   read the failed file, then run again and compare the two clean files.

### 7.15 Scripting a transform step

The six built-in steps of [7.14](#714-how-to-transform-every-step-with-an-example) cover
most of what a record needs. A `script` step is the way out when they cannot say it:
your own JavaScript, run over each batch, inside the same accounting and the same
failed file as every other step. This section is how to write one, and four use cases
that are complete and runnable. The scripts are in
[`examples/steps/`](../../examples/steps/) and the recipe that chains all four is
[`examples/transform-scripted.yml`](../../examples/transform-scripted.yml); every
output below is from a real run of it.

#### Reach for a script when

- A field has to be **taken apart** in a way the field map's closed list of operations
  cannot express: a packed description, a code with meaning in its positions.
- A record has to be **checked against something else**: a row of another table, a list
  of known customers, last month's file.
- A record has to be **compared with its neighbours**: a running total, a repeat, a
  sequence.
- A condition needs real logic: several fields, a loop, arithmetic that must be exact.

Everything else is better in a built-in step, because `portara validate` checks those
and nobody has to read code to know what a recipe does. In particular, a value from a
table is a `lookup`, a category by text is `rules`, a cast is `map`, and dropping a
record by a condition is `filter`.

#### The contract

A script is an ES module next to the recipe that exports one function:

```javascript
export async function apply(rows, ctx) {
  return { ok: [...], failed: [...] }
}
```

| | What it is |
| --- | --- |
| `rows` | One **batch** of the ledger, as a list of `{ meta, payload }`. Read `row.payload` freely; treat `row.meta` as read-only |
| `ctx` | `runId`, `sourceId`, `workDir` (the `.portara/` folder) and `logger` with `debug`, `info`, `warn`, `error`. It also has `now()`, which a script must not use |
| `ok` | The records to keep going. Each must be an **input record**, with its `meta` unchanged; the `payload` is yours |
| `failed` | `{ row, errorClass, message }` for records to set aside. `errorClass` is `terminal`, or `retryable` when a later run could pass it. The engine fills in the step id |
| Dropped | A record in neither list. Counted as `dropped` in the report, written to neither file, not an error |

Five rules, and what breaks if you ignore them:

1. **Never change `meta`.** A returned record whose stamp differs from the input stops
   the whole run with a contract error, because the receipt number is what a `merge`
   load matches on.
2. **Never invent a record**, and never return the same input record twice. Both are
   contract errors for the same reason.
3. **Fail a record by returning it in `failed`.** Throwing stops the run with exit `1`.
   Throw only for something that makes every record meaningless, such as a missing
   snapshot file.
4. **Be deterministic.** No clock, no random numbers, no network, no database
   connection, no file that changes while the run goes on. The engine's promise that a
   second run is byte-identical rests on it, and it cannot check this for you.
5. **One batch at a time.** A script never sees the whole stream, so anything that
   compares records works inside a batch only. Batch size comes from the source.

The module is loaded when the recipe is compiled, before any record is read, so a
missing file, a syntax error or a module without `apply` is reported with exit `3`
and nothing runs.

#### Use case 1: check a record against another table, and fill fields from it

The question this answers: *does this order's customer exist in my `customers` table,
and what does that row say?*

A script must not query the database, so the table is **snapshotted to a file** by the
scheduled script, just before the transform, and the script reads that file once. The
snapshot is a tab-separated file with a header line, `tables/customers.tsv`; its
columns, a sample and the `mysql` command that writes it are in the header comment of
the example script (for Postgres, `psql "$PG_URL" -At -F $'\t' -c 'SELECT ...'` and add
the header line yourself).

[`examples/steps/match-customer.mjs`](../../examples/steps/match-customer.mjs)
builds two indexes from it, by customer code and by name, and matches each record:

```javascript
const lines = readFileSync(SNAPSHOT, 'utf8').split('\n').filter((line) => line !== '')
// … two indexes, by customer code and by name, filled from the header's column names …

export async function apply(rows) {
  const ok = []
  const failed = []
  for (const row of rows) {
    const match = find(row.payload.customer)
    if (match === undefined) {
      if (REQUIRE_MATCH) {
        failed.push({
          row,
          errorClass: 'retryable', // add the customer, run again, it passes
          message: 'customer is not in the customers table',
        })
        continue
      }
      ok.push({ ...row, payload: { ...row.payload, customerKnown: false } })
      continue
    }
    ok.push({
      ...row,
      payload: {
        ...row.payload,
        customerKnown: true,
        customerId: Number(match.id),
        // Fill the category from the table, without overwriting one already set
        category: row.payload.category ?? (match.default_category || null),
      },
    })
  }
  return { ok, failed }
}
```

It reads the code and the name from the record's `customer` object.
Two points of style worth copying: the match is on a **normalised** value (code
without blanks and in upper case, name trimmed and in lower case), and the fill
uses `??` so that a category an earlier `rules` step chose is not overwritten.

`REQUIRE_MATCH` is the interesting switch. Left off, an unknown customer is a fact
recorded on the record (`customerKnown: false`) and the load goes ahead. Turned on,
it is a `retryable` failure: the record waits in the failed file, and once the
customer is in the table the same ledger transforms clean. Use `retryable` exactly
there, for something a later run can fix without a person editing data.

**Updating the other table** is not this step's job. A transform writes to its output
record only. If a customer needs a `last_seen` date, put one SQL statement in the
scheduled script after `portara load`, so the write happens in the database against the
rows that really landed.

#### Use case 2: drop a record the batch already holds

[`examples/steps/drop-repeats.mjs`](../../examples/steps/drop-repeats.mjs) in full.
Leaving a record out of both lists is how a script drops it:

```javascript
export async function apply(rows, ctx) {
  const seen = new Set()
  const ok = []
  for (const row of rows) {
    if (seen.has(row.meta.idempotencyKey)) continue
    seen.add(row.meta.idempotencyKey)
    ok.push(row)
  }
  if (ok.length !== rows.length) {
    ctx.logger.info('dropped repeats in batch', { dropped: rows.length - ok.length })
  }
  return { ok, failed: [] }
}
```

This is the one use case to be careful with, because it is **not** how Portara defends
against duplicates. A script sees one batch, so it cannot remove a repeat that arrives
in the next batch, in tomorrow's run, or in an overlapping window. That job belongs to
the receipt number and `write: { mode: merge }`, which overwrites the earlier copy
instead of adding a second one. Script-level dropping is for a repeat **inside** one
batch, which is what an export that lists a line twice gives you.

Note `ctx.logger`: with `--verbose` its messages go to the error stream as one JSON
object each, so a dropped-record count is visible without polluting the output files:

```text
{"ts":"2026-12-10T20:10:12.245Z","level":"info","msg":"dropped repeats in batch","dropped":1}
```
 Never log a field
value; the engines keep values out of logs on purpose.

#### Use case 3: take apart a packed field

A `details` column holds slash-separated parts in no fixed order:
`BOXES 2 / TRACK 99888 / KG 1.250`. The field map cannot express this, and a single
regular expression would have to allow for every order.
[`examples/steps/parse-shipping-details.mjs`](../../examples/steps/parse-shipping-details.mjs)
walks the parts and recognises each one:

```javascript
const BOXES = /^BOXES (\d+)$/
const TRACKING = /^TRACK (\d+)$/
const WEIGHT = /^KG (\d+(?:\.\d+)?)$/

function parse(text) {
  const out = {}
  for (const part of text.split('/')) {
    const trimmed = part.trim()
    if (trimmed === '') continue
    const boxes = BOXES.exec(trimmed)
    // … tracking, weight …
    if (boxes !== null) out.boxes = boxes[1]
    else if (tracking !== null) out.trackingNumber = tracking[1]
    else if (weight !== null) out.weightKg = weight[1]
    else return undefined // an unknown part: refuse the whole field
  }
  return Object.keys(out).length === 0 ? undefined : out
}
```

Three decisions in it are worth taking for your own parser. An **unknown part fails the
record** (`terminal`), so the day the source changes its format you get a failed file
instead of silently half-parsed rows. An **empty field is not a failure**, because the
rest of the record is still good. And the extracted values **stay text**: a weight or a
count keeps every digit it was written with, and a later `map` step casts it. Turning
it into a number in the script is how a decimal quietly loses its last digit.

The step also sets the fields it did not find to `null`, so that every record out of it
has the same shape. That matters for the load: a column the first records never mention
is created later and widened, and a uniform shape keeps the effective schema stable.

#### Use case 4: compare a record with its neighbours

An export's running totals should form a chain: each total is the one before it plus
the amount. No single-record step can check that.
[`examples/steps/check-running-total.mjs`](../../examples/steps/check-running-total.mjs)
walks the batch per currency and records the result:

```javascript
export async function apply(rows) {
  const previous = new Map()
  const ok = rows.map((row) => {
    const currency = row.payload.currency ?? ''
    const total = cents(row.payload.runningTotal)
    const amount = cents(row.payload.amount)
    const before = previous.get(currency)
    if (total !== undefined) previous.set(currency, total)
    if (before === undefined || total === undefined || amount === undefined) {
      return { ...row, payload: { ...row.payload, runningTotalOk: null, runningTotalGap: null } }
    }
    const gap = total - (before + amount)
    return {
      ...row,
      payload: {
        ...row.payload,
        runningTotalOk: gap === 0,
        runningTotalGap: gap === 0 ? null : decimal(gap),
      },
    }
  })
  return { ok, failed: [] }
}
```

Four things it gets right. The arithmetic is in **whole cents**, through a `cents()`
helper, never in floating-point numbers, so `0.1 + 0.2` cannot invent a one-cent gap.
It keeps one chain **per currency**, because totals in different currencies do not add
up. A record it cannot judge gets `null`, not `false`: the first record of a batch has
no predecessor, and a source that sends no totals is not a source with broken totals.
And it **records rather than fails**, because one odd total is not a reason to throw an
export away. Act on the flag in a following step:

```yaml
- filter: 'runningTotalOk != false' # or rules, to tag it for review
```

#### Run all four

The recipe chains them after the ordinary steps that shape the fields they read:

```yaml
transforms:
  - map:
      reference: { from: Ref, cast: string }
      amount: { from: Amount, cast: decimal, locale: el, scale: 2 }
      runningTotal: { from: Total, cast: decimal, locale: el, scale: 2 }
      currency: { from: Currency }
      details: { from: Details }
      customerName: { from: Customer }
  - derive:
      customer: '{ name: customerName }'
  - rules:
      - when: "customerName|lower|contains('bakery')"
        set: { category: food }
  - script: ./steps/drop-repeats.mjs
  - script: ./steps/check-running-total.mjs
  - script: ./steps/match-customer.mjs
  - script: ./steps/parse-shipping-details.mjs
```

The export has seven lines: one reference listed twice, one running total out by
eleven cents, one `Details` field the parser does not know, and two customers that are
in the customers snapshot. To run it, make a folder with the recipe, the scripts, the
export and the snapshot:

```bash
mkdir demo-scripted && cd demo-scripted && mkdir orders tables
cp ../examples/transform-scripted.yml . && cp -r ../examples/steps .
cat > orders/april.csv <<'EOF'
Date,Ref,Amount,Total,Currency,Customer,Details
02/04/2026,1001,"125,00","125,00",EUR,Acme Ltd,BOXES 2 / TRACK 99887
03/04/2026,1002,"84,00","209,00",EUR,Blue Bakery,KG 1.250 / TRACK 99888 / BOXES 1
03/04/2026,1002,"84,00","209,00",EUR,Blue Bakery,KG 1.250 / TRACK 99888 / BOXES 1
03/04/2026,1003,"15,99","224,99",EUR,Northwind Books,TRACK 99889
05/04/2026,1004,"200,00","424,88",EUR,Lucky Games,BOXES 4 / TRACK 99890
06/04/2026,1005,"30,00","454,88",EUR,Corner Cafe,COLLECTED IN STORE
07/04/2026,1006,"1.000,00","1.454,88",EUR,Northwind Books,
EOF
printf 'id\tcode\tname\tdefault_category\n7\tC-0007\tAcme Ltd\twholesale\n12\tC-0012\tNorthwind Books\tretail\n' > tables/customers.tsv
```

```bash
portara extract transform-scripted.yml --out tx.ndjson
portara transform transform-scripted.yml --in tx.ndjson --out clean.ndjson
```

```text
✔ transform-scripted.yml: scripted transform run 01M9GS7SCJJH8E0CM10KPCV9K4
  main  7 read → 5 ok · 1 failed · 1 dropped  1 batches → clean.ndjson
  steps  0:map 0 · 1:derive 0 · 2:rules 0 · 3:script 1 dropped · 4:script 0 · 5:script 0 · 6:script 1 failed
  failed → clean.failed.ndjson  cursor file-watermark [{"hash":"c69e01…","mtime":"2026-12-10T20:10:11.234Z","name":"orders/april.csv","size":545}]  in 21ms
```

The `steps` line reads left to right: step `3` dropped the repeat, step `6` failed the
unparseable record, and the exit code is `0`. Three of the five clean records, shortened
to the fields the scripts added:

```text
{"reference":"1001","customerName":"Acme Ltd","amount":"125.00","runningTotal":"125.00","runningTotalOk":null,"runningTotalGap":null,"customerKnown":true,"customerId":7,"category":"wholesale","boxes":"2","trackingNumber":"99887","weightKg":null}
{"reference":"1002","customerName":"Blue Bakery","amount":"84.00","runningTotal":"209.00","runningTotalOk":true,"runningTotalGap":null,"customerKnown":false,"category":"food","boxes":"1","trackingNumber":"99888","weightKg":"1.250"}
{"reference":"1004","customerName":"Lucky Games","amount":"200.00","runningTotal":"424.88","runningTotalOk":false,"runningTotalGap":"-0.11","customerKnown":false,"boxes":"4","trackingNumber":"99890","weightKg":null}
```

Acme matched the snapshot by name, so it carries `customerId` `7` and the table's
category. The bakery matched nothing, kept the category the `rules` step gave it, and
shows its weight as text. The Lucky Games line is the broken link: `runningTotalOk`
false with the gap named, and still clean, still loadable, flagged for a person. The
failed record, at step `6`, holds everything the earlier scripts had already added to
it:

```text
{"errorClass":"terminal","message":"details field has a part the parser does not know","row":{"meta":{"idempotencyKey":"917f4bd3…","ordinal":5, …},"payload":{"reference":"1005","customerName":"Corner Cafe","details":"COLLECTED IN STORE","customerKnown":false,"runningTotalOk":true, …}},"stepId":"6:script"}
```

Run the transform again into a second file and compare: byte-identical, which is the
check that the four scripts really are deterministic.

#### Order matters more than with built-in steps

Scripts can remove records, and a script that compares neighbours is sensitive to that.
Put the comparing script **before** any step that drops or fails records, or a removed
record looks exactly like a broken chain. With the running-total check last in this
recipe, a record that fails at the parser is gone before the chain is walked, the record
after it is measured against the wrong predecessor, and its flag names a gap the size
of the removed record's amount (`30.00` here). The order above avoids it.

Three more ordering rules follow from that:

- Put a `map` that casts the fields a script reads **before** the script, so it gets
  `"125.00"` and not `"125,00"`.
- Put `drop-repeats` first among the scripts, so the others never see the repeat.
- Put the steps that **fail** records last, so a record that is about to be set aside has
  already been enriched, and its entry in the failed file shows you everything known
  about it.

#### Before you call a script done

1. **Run it twice** into two files and `cmp` them. Any difference means something in it
   is not deterministic.
2. **Check the accounting** in the report: for each step, records in equals ok plus
   failed plus dropped. A surprise in `dropped` is usually a forgotten `continue`.
3. **Read the failed file.** Every message should name the field and the reason, and no
   message should contain a value from the data.
4. **Try it on real data** with `--max-row-errors 0`, which stops the run at the first
   batch that produces a failure, with exit `1` and no `end` line, so you see the
   problem instead of a long clean file with one gap in it.
5. **Confirm `meta` is untouched**: if the run ends with a contract error naming your
   step, a spread has copied `meta` from the wrong place.

### 7.16 Read a Postgres or MySQL table

The run below is real, against a throwaway `postgres:16` container. To follow along:

```bash
docker run -d --name crm-pg -e POSTGRES_PASSWORD=pw -e POSTGRES_DB=crm -p 127.0.0.1:55432:5432 postgres:16
docker exec crm-pg psql -h 127.0.0.1 -U postgres -d crm -c "
CREATE TABLE customers (customer_id integer PRIMARY KEY, name text NOT NULL, email text, updated_at timestamp);
INSERT INTO customers VALUES
 (1,'Ada','ada@example.test','2026-11-01 09:00'), (2,'Brian',NULL,'2026-11-02 10:30'),
 (3,'Chen','chen@example.test','2026-11-03 08:15'), (4,'Dora','dora@example.test','2026-11-05 17:45'),
 (5,'Emil','emil@example.test','2026-11-06 12:00');"
export CRM_URL=postgres://postgres:pw@127.0.0.1:55432/crm
```

`updated_at` is deliberately nullable here, to show what a NULL does. The recipe,
`customers.yml`:

```yaml
version: 1
pipeline: crm-customers
source:
  id: crm
  type: postgres
  connection: ${env.CRM_URL}
  table: customers
  columns: [customer_id, name, email, updated_at]
incremental: { cursorField: updated_at, overlap: 1h }
target: { id: out, type: ndjson, path: ./out/customers.ndjson }
```

```bash
portara validate customers.yml
portara extract customers.yml --out customers.ndjson --cursor-file cursors.json
```

```text
✔ customers.yml: pipeline crm-customers (migration) postgres:crm → ndjson:out
✔ customers.yml: crm (postgres) run 01M6ZQF364C1E3HZC0YDZ5NC6R
  customers  5 rows  1 batches → customers.ndjson  cursor keyset "2026-11-06T12:00:00.000Z"
  total  5 rows  1 batches in 52ms  cache 0 hits / 0 misses / 0 writes
```

`cursors.json` now holds `{ "customers": { "kind": "keyset", "value":
"2026-11-06T12:00:00.000Z" } }`. The ledger's header names `customer_id` as the key
field and `updated_at` as the cursor field. Run the same command again:

```text
✔ customers.yml: crm (postgres) run 01M6ZQF3H7TQSRQPHNS55WD5WT
  customers  1 rows  1 batches → again.ndjson  cursor keyset "2026-11-06T12:00:00.000Z"
  total  1 rows  1 batches in 50ms  cache 0 hits / 0 misses / 0 writes
```

One row: Emil, whose `updated_at` is the bookmark itself. The read starts **at** the
bookmark less the hour of overlap, so the boundary row is read again, with the same
receipt number as the first time (`c5faea83…` both times). A `merge` load makes that
harmless.

**A NULL in the cursor column.** Add a customer with no `updated_at`, and one with:

```bash
docker exec crm-pg psql -h 127.0.0.1 -U postgres -d crm -c "INSERT INTO customers VALUES
 (6,'Fern','fern@example.test',NULL), (7,'Gus','gus@example.test','2026-11-07 08:00')"
portara extract customers.yml --out c3.ndjson --cursor-file cursors.json
```

```text
✖ customers.yml: 1 problem
  /  source: "customers" has 1 row with NULL in cursor column "updated_at" (written to …/.portara/rejects/01M6ZQF9H4H8SZ7X0PN679PE79/customers.ndjson); a NULL is no keyset position: fix them at the source, or set onError: reject to read on without them
```

Exit `1`, and the bookmark has not moved. The rejects file holds the row as read:

```text
{"stream":"customers","reason":"NULL in cursor column \"updated_at\"","raw":{"customer_id":6,"name":"Fern","email":"fern@example.test","updated_at":null}}
```

Adding `onError: reject` to the `source:` block lets the run continue: it read 2 rows
(Emil again at the boundary, and Gus) and left Fern out, with the warning visible only
under `--verbose`. Fern stays out of every run until her row changes. Fix the column
instead:

```bash
docker exec crm-pg psql -h 127.0.0.1 -U postgres -d crm -c "UPDATE customers SET updated_at = '2026-11-07 07:30' WHERE customer_id = 6;
ALTER TABLE customers ALTER COLUMN updated_at SET NOT NULL"
```

If you cannot change the table, read it through a query source that gives every row a
value:

```yaml
source:
  id: crm
  type: postgres
  connection: ${env.CRM_URL}
  stream: customers
  query: >-
    SELECT customer_id, name, email,
           COALESCE(updated_at, timestamp '1970-01-01') AS changed_at
    FROM customers
  cursorField: changed_at
  orderBy: [customer_id]
key: { strategy: natural, fields: [customer_id] }
```

```text
✔ customers-query.yml: crm (postgres) run 01M6ZQFGQ5S72YRS5F40Y52RMY
  customers  7 rows  1 batches → q.ndjson  cursor keyset "2026-11-07T08:00:00.000Z"
  total  7 rows  1 batches in 39ms  cache 0 hits / 0 misses / 0 writes
```

All seven rows, Fern included. A query is not inspected, so name the key in `key.fields`;
without it every row gets a content hash, which changes whenever any column does.

**A backfill from a date.** With the column fixed, `--since` reads from a date and
ignores the bookmark:

```bash
portara extract customers.yml --out s.ndjson --since 2026-11-05
```

```text
✔ customers.yml: crm (postgres) run 01M6ZQFQ86MF2E0RT36SA08NMX
  window from 2026-11-05 (--since 2026-11-05)
  customers  4 rows  1 batches → s.ndjson  cursor keyset "2026-11-07T08:00:00.000Z"
  total  4 rows  1 batches in 50ms  cache 0 hits / 0 misses / 0 writes
```

Dora, Emil, Fern (now 2026-11-07 07:30) and Gus.

**A table with no cursor column named.** A single-column primary key becomes the
cursor. For an `orders` table keyed by `order_id`:

```text
✔ orders.yml: crm (postgres) run 01M6ZQFYB18GX6K3W9NVE11W4H
  orders  3 rows  1 batches → orders.ndjson  cursor keyset 103
  total  3 rows  1 batches in 54ms  cache 0 hits / 0 misses / 0 writes
```

That suits a table where rows are only ever added. If rows are updated in place, an id
bookmark never sees the change; use an `updated_at` the application maintains.

**A float as the cursor** is refused before any page is read:

```text
✖ rates.yml: 1 problem
  /  source: cursor column "rate" is an approximate float (double precision); pick an exact-typed cursor column (integer, numeric/decimal, date, timestamp or text)
```

**Then the rest of the chain.** `transform` and `load` take the ledger as from any other
source. `examples/postgres-nightly-sync.yml` is the whole Postgres → Postgres nightly
recipe, merging on `customer_id`:

```bash
export CRM_URL=postgres://…/crm DW_URL=postgres://…/dw
portara extract   examples/postgres-nightly-sync.yml --out crm.ndjson --cursor-file cursors.json
portara transform examples/postgres-nightly-sync.yml --in crm.ndjson --out clean.ndjson
portara load      examples/postgres-nightly-sync.yml --in clean.ndjson
```

`portara introspect customers.yml` profiles the table like any source (types, counts and
shapes, no values), and marks `customer_id` and `updated_at` as candidate key and
cursor. `portara draft --type postgres` asks for the options above. Remove the container
with `docker rm -f crm-pg`.

### 7.17 Classify rows with Claude

This walks through a small recipe with an `llm-classify` step: read a CSV file of
expenses and income, let the rules place what they can, and send only the rest to a
Claude model, through the Anthropic API, which answers from a list of categories you
wrote. Rows the model cannot place are **kept**, marked for you to review. The model is
Claude Opus 5.5 unless you name another.

**What leaves your machine.** Only the fields in the step's `send` list, for the rows
still without a category. Nothing else: no account number, no record stamp, no raw
row. `portara validate` and `portara transform` refuse with exit `3` a recipe whose
`send` has, as any segment of a dotted path, a name that stands for an account
identifier, a card number or a whole record: `account`, `accountid`, `accountnumber`,
`accountno`, `card`, `cardnumber`, `pan`, `maskedpan`, `sortcode`, `bic`, `swift`,
`raw`, `payload`, `meta` and the two standard account-number formats (the complete list
is `FORBIDDEN_SEND_SEGMENTS` in `packages/transform/src/compile.ts`). Names are
compared after lower-casing and removing `_`, `-` and spaces (so
`customer.account_number`, `sort_code` and `card-number` are all refused). A `*`
segment and an empty segment (`a..b`) are refused too. A `send` field whose value turns
out to be an object or a list (for example `send: [customer]` when `customer` is an
object that holds a name and an account number) stops the run with exit `3` before any
call, naming the row: send a leaf such as `customer.name` instead. Rows a rule has
already categorised are never sent by default (the default `when` selects only rows
whose `category` is null or absent).

**The step**, as the recipe below writes it:

```yaml
- llm-classify:
    instructions: ./classify/classify.md
    taxonomy: ./classify/categories.yml
    send: [description, amount, currency, date]
    minConfidence: 0.7
    onLowConfidence: unclassified
```

Every option (`instructions` and `send` are required, the rest have defaults):

| Option | Meaning | Default |
| --- | --- | --- |
| `instructions` | A Markdown file, relative to the recipe: what the business is, what counts as personal, how to treat refunds. The model reads it with every batch | none (required) |
| `send` | The fields the model may see, dotted paths allowed (`counterparty.name`) | none (required) |
| `taxonomy` | A YAML file of up to three levels (group, category, optional detail). With it the list is **closed**: the model can answer only with an entry from it. Without it the step runs in **open mode** (below) | open mode |
| `when` | An expression selecting the rows to send | rows whose `category` is `null` or absent |
| `model` | The model id | `claude-opus-5-5` |
| `promptVersion` | Bump it to throw away cached answers after you change the prompt design | `1` |
| `flags` | Review flags the model may attach to an answer, written as `name: meaning`, one line each. The meaning is shown to the model. A name is lower-case letters, digits and dashes. `needs-review` is always available, and the step adds it itself to a row it could not place. An answer carrying a flag you did not declare is rejected and the row is marked `unclassified` | `needs-review` only |
| `batchSize` | Distinct rows per model call, 1 to 100. The model thinks before it answers and both count against the reply's 16,000-token budget, so a larger batch would be cut off, marked `unclassified`, not cached, and paid for again on every rerun | `50` |
| `minConfidence` | Below this, the model's answer is not trusted (0 to 1) | `0.7` |
| `onLowConfidence` | `unclassified`: discard the weak answer and mark the row; `flag`: keep the answer and add `needs-review` | `unclassified` |
| `cache` | Keep answers on disk so a rerun costs nothing | `true` |
| `apiKey` | Write it as `${env.NAME}`. This is advice, not enforced: a literal key in the YAML is accepted, and would end up in git with the recipe. Omitted: the key comes from `ANTHROPIC_API_KEY` | `ANTHROPIC_API_KEY` |

The step knows nothing about your subject. The role it gives the model is neutral ("a
data classifier"), so the instructions file is where you say what the rows are. Flags
work the same way: declare the ones that mean something for your data.

```yaml
- llm-classify:
    instructions: ./classify/classify.md
    send: [description, amount]
    flags:
      refund: the row returns money for an earlier payment
      personal: the spend looks personal rather than business
```

Changing the flags changes the request, so rows are asked again once instead of being
answered from the cache.

The taxonomy file used below:

```yaml
- Expenses:
    - Entertainment
    - Travel: [Flights, Hotels, Local transport]
    - Software services
- Cash inflows:
    - Client payments
    - Funding or money transfer
```

**Try it without a key.** The runs below are real, but they did not call a model: the
environment variable `PORTARA_LLM_FIXTURE` pointed at a file of recorded answers, which
stands in for the model. It is how the tests and `scripts/verify-m7a.sh` run offline.
The file is `{ "answers": [ { "match": …, "answer": … } ] }`: a `match` holds some of
the sent fields of a row, an `answer` is shaped like the model's. Make a folder with a
small file of rows, the instructions, the taxonomy, the recipe and the recorded
answers. Two rows have a rule; four go to the model. The recorded model is sure about
the hotel and the invoice, unsure about the cafe (confidence 0.4), and names a
category, Gambling, that is not in the taxonomy:

```bash
mkdir classify-demo && cd classify-demo && mkdir expenses classify
cat > expenses/april.csv <<'EOF'
date,amount,currency,description
2026-04-02,-12.99,EUR,NETFLIX.COM
2026-04-03,-18.40,EUR,Uber trip
2026-04-05,-212.00,EUR,Hilton Hotels London
2026-04-07,1500.00,EUR,Acme Ltd invoice 114
2026-04-09,-9.50,EUR,Corner Cafe
2026-04-11,-40.00,EUR,Lucky Casino
EOF
cat > classify/classify.md <<'EOF'
We are a small consulting company. Each row is one line of our expenses and
income ledger. Classify it by its description, amount, currency and date, using
only the categories you are given.

Negative amounts are money going out, positive amounts are money coming in.

If you cannot tell what a row is, give a low confidence and explain why in the
note. Never invent a category.
EOF
cat > classify/categories.yml <<'EOF'
- Expenses:
    - Entertainment
    - Travel: [Flights, Hotels, Local transport]
    - Software services
- Cash inflows:
    - Client payments
    - Funding or money transfer
EOF
cat > classify.yml <<'EOF'
version: 1
pipeline: classify
source:
  id: expenses
  type: csv
  path: ./expenses/*.csv
transforms:
  - map:
      amount: { cast: decimal, scale: 2 }
  - rules:
      - when: "description|lower|contains('netflix')"
        set: { category: Entertainment, categoryGroup: Expenses, categoryMethod: rule }
      - when: "description|lower|contains('uber')"
        set: { category: Travel, categoryGroup: Expenses, categoryMethod: rule }
  - llm-classify:
      instructions: ./classify/classify.md
      taxonomy: ./classify/categories.yml
      send: [description, amount, currency, date]
      minConfidence: 0.7
      onLowConfidence: unclassified
EOF
cat > answers.json <<'EOF'
{ "answers": [
  { "match": { "description": "Hilton Hotels London" },
    "answer": { "categoryGroup": "Expenses", "category": "Travel", "categoryDetail": "Hotels",
                "confidence": 0.94, "note": "hotel chain name in the description", "flags": [] } },
  { "match": { "description": "Acme Ltd invoice 114" },
    "answer": { "categoryGroup": "Cash inflows", "category": "Client payments", "categoryDetail": null,
                "confidence": 0.91, "note": "customer invoice, money in", "flags": [] } },
  { "match": { "description": "Corner Cafe" },
    "answer": { "categoryGroup": "Expenses", "category": "Entertainment", "categoryDetail": null,
                "confidence": 0.4, "note": "a cafe, probably personal", "flags": [] } },
  { "match": { "description": "Lucky Casino" },
    "answer": { "categoryGroup": "Expenses", "category": "Gambling", "categoryDetail": null,
                "confidence": 0.95, "note": "casino", "flags": [] } }
] }
EOF
portara validate classify.yml
portara extract classify.yml --out tx.ndjson
PORTARA_LLM_FIXTURE=answers.json portara transform classify.yml --in tx.ndjson --out clean.ndjson
```

The transform prints:

```text
✔ classify.yml: classify transform run 01M9GQR2PXY7D12XE54Y7RBMS9
  main  6 read → 6 ok · 0 failed · 0 dropped  1 batches → clean.ndjson
  steps  0:map 0 · 1:rules 0 · 2:llm-classify 0
  llm  1 calls · 0 cached · 4 sent · 2 unclassified · ~$0
  failed → clean.failed.ndjson  cursor file-watermark [{"hash":"3e421d0a3784ff1b6ea0adeba90012af09f6f36cd70e129c4e36c16cdd281e25","mtime":"2026-12-10T19:44:07.032Z","name":"expenses/april.csv","size":255}]  in 22ms
```

Six rows in, six out, none failed. The `llm` line says: one call to the model, no
answers found in the cache, four rows sent, two rows marked `unclassified`, and the
estimated cost. It is `~$0` here because recorded answers use no tokens; a real run
shows the dollars the ledger estimates, or `n/a` for a model whose price Portara does
not know. The clean rows, shown with `jq` (any JSON tool will do; `jq` prints a field a
row does not have as `null`):

```text
{"description":"NETFLIX.COM","categoryGroup":"Expenses","category":"Entertainment","categoryDetail":null,"categoryConfidence":null,"categoryMethod":"rule"}
{"description":"Uber trip","categoryGroup":"Expenses","category":"Travel","categoryDetail":null,"categoryConfidence":null,"categoryMethod":"rule"}
{"description":"Hilton Hotels London","categoryGroup":"Expenses","category":"Travel","categoryDetail":"Hotels","categoryConfidence":0.94,"categoryMethod":"llm"}
{"description":"Acme Ltd invoice 114","categoryGroup":"Cash inflows","category":"Client payments","categoryDetail":null,"categoryConfidence":0.91,"categoryMethod":"llm"}
{"description":"Corner Cafe","categoryGroup":null,"category":null,"categoryDetail":null,"categoryConfidence":null,"categoryMethod":"unclassified"}
{"description":"Lucky Casino","categoryGroup":null,"category":null,"categoryDetail":null,"categoryConfidence":null,"categoryMethod":"unclassified"}
```

**The rows the model could not place** are in `clean.ndjson` with everything else.
`categoryMethod` is the filter for your manual pass:

```bash
jq -c 'select(.type=="row" and .row.payload.categoryMethod=="unclassified") | .row.payload | {description,categoryMethod,categoryNote,flags}' clean.ndjson
```

```text
{"description":"Corner Cafe","categoryMethod":"unclassified","categoryNote":"low confidence 0.4 < 0.7; model proposed Expenses > Entertainment: a cafe, probably personal","flags":["needs-review"]}
{"description":"Lucky Casino","categoryMethod":"unclassified","categoryNote":"category \"Gambling\" is not under group \"Expenses\"","flags":["needs-review"]}
```

An unclassified row has `categoryGroup`, `category`, `categoryDetail` and
`categoryConfidence` set to `null`, `categoryMethod` set to `unclassified`,
`categoryNote` holding the reason in one line, and `needs-review` added to `flags` (any
flags the row already had stay). The failed file stays empty: failing to classify a row
is never a reason to leave it out. The receipt number is untouched, as for every step.

**Run it again.** The answers are on disk under `.portara/llm-cache/` (`--work-dir`
moves it), one file per distinct question, named by a hash of the model, the prompt
version, the instructions and taxonomy text and the fields sent:

```bash
PORTARA_LLM_FIXTURE=answers.json portara transform classify.yml --in tx.ndjson --out clean2.ndjson
```

```text
✔ classify.yml: classify transform run 01M9GQR3BSVPWFS9H33GAB29NC
  main  6 read → 6 ok · 0 failed · 0 dropped  1 batches → clean2.ndjson
  steps  0:map 0 · 1:rules 0 · 2:llm-classify 0
  llm  0 calls · 4 cached · 0 sent · 2 unclassified · ~$0
  failed → clean2.failed.ndjson  cursor file-watermark [{"hash":"3e421d0a3784ff1b6ea0adeba90012af09f6f36cd70e129c4e36c16cdd281e25","mtime":"2026-12-10T19:44:07.032Z","name":"expenses/april.csv","size":255}]  in 21ms
```

Zero calls, and `clean2.ndjson` is byte-identical to `clean.ndjson`. The two rejected
answers were cached as the model returned them, so the same two rows are marked again
without asking. What is **not** cached is a row that got no valid answer at all (the
answer was missing, cut off or duplicated, or the provider was down or refused): it is
asked again next run. Change the instructions or the taxonomy file, or bump
`promptVersion`, and every row is asked again. A rerun that finds every answer in the
cache needs no key. A cache file that cannot be read counts as a miss, with a warning.

With `--json` the report gains an `llm` section (this is the rerun):

```text
  "llm": {
    "calls": 0,
    "failedCalls": 0,
    "sent": 0,
    "cacheHits": 4,
    "unclassified": 2,
    "inputTokens": 0,
    "outputTokens": 0,
    "cacheReadTokens": 0,
    "cacheWriteTokens": 0,
    "estimatedUsd": 0
  },
```

`calls` counts model calls, `failedCalls` those that ended in an outage or a refusal
(their rows are marked), `sent` the distinct rows asked about, `cacheHits` the answers
found on disk, `unclassified` the rows marked, and the four token counts are what the
API reported. `estimatedUsd` is `null` for a model not in Portara's price table.

**Open mode: let the model propose the names.** Delete the `taxonomy:` line (or leave
it out of a new recipe) and the model names a group, a category and, where useful, a
detail for each row, in its own words. To keep the names consistent across calls the
step passes the names used so far into each later call and asks the model to prefer an
existing name. A name that would sit at two different places in the tree is not
adopted: that row is marked `unclassified`. At the end of the run the step writes
`categories.discovered.yml` **next to the recipe**, each name with its row count (rows
the model could not place are not counted), and the `--json` report lists the names in
`llm.discovered`. The draft is regenerated on every open-mode run while it keeps its
generated header line (`# Discovered by llm-classify ...`); once you edit it and remove
that line it is left alone, and the fresh draft is written to
`categories.discovered.new.yml` with a warning naming both files.
The same six rows in open mode, from a copy of the recipe without the
`taxonomy:` line in a folder of its own, give this file:

```text
# Discovered by llm-classify (2:llm-classify): 3 rows. Review, edit, then reference this file as taxonomy: to close the list.
- Cash inflows: # 1 rows
    - Client payments # 1 rows
- Expenses: # 2 rows
    - Gambling # 1 rows
    - Travel: # 1 rows
        - Hotels # 1 rows
```

and this in the report:

```text
  "discovered": [
    "Cash inflows",
    "Cash inflows > Client payments",
    "Expenses",
    "Expenses > Gambling",
    "Expenses > Travel",
    "Expenses > Travel > Hotels"
  ]
```

Gambling is accepted here because nothing closes the list; only the cafe is marked
`unclassified`, for its low confidence. The file is a **draft for you**: review it, edit
the names, then reference it as `taxonomy:` and the list is closed. Until you do, each
run may name things a little differently, and a rule that matches on `category` should
match values you have seen in that file. At most one `llm-classify` step in a recipe
may run in open mode.

**With a real key.** Set `ANTHROPIC_API_KEY` (or name another variable with
`apiKey: ${env.MY_KEY}`) and run the same command without `PORTARA_LLM_FIXTURE`. With
rows to send and no key, the run stops before any call:

```text
✖ classify.yml: 1 problem
  /  Anthropic API key missing or rejected
  → Set ANTHROPIC_API_KEY, or apiKey: ${env.NAME} on the llm-classify step
```

and the exit code is `4`. With `--json` the same text is in `errors` and the hint is a
top-level `instructions`. The key is read only from the recipe's `apiKey` or
`ANTHROPIC_API_KEY`; `ANTHROPIC_AUTH_TOKEN` and `ANTHROPIC_BASE_URL` are ignored, and
the endpoint is fixed at `https://api.anthropic.com`. (The Anthropic library still reads
`ANTHROPIC_CUSTOM_HEADERS` and `ANTHROPIC_LOG` from your shell. Its OpenTelemetry
variables, `ANTHROPIC_OPEN_TELEMETRY_TRACES_CONTENT_MODE` included, are not read: the
client is built with tracing off, so no span can carry the prompt text.) The model is asked at
low effort for an answer that matches a JSON schema, and the instructions and taxonomy
are marked for the provider's prompt cache. For every model except Haiku the call also
asks for the provider's server-side refusal fallback, so a batch the first model
declines is retried on another model inside the same call; Haiku does not support it.

**What a real run costs.** Prices are per million tokens, as published on 2026-11-25:

| Model | Input | Output |
| --- | --- | --- |
| `claude-opus-5-5` (default) | $4 | $20 |
| `claude-haiku-5-5` | $0.10 | $0.50 |

The `~$` on the `llm` line is computed from the tokens the API reports and this table.
Two assumptions in it are the builder's, not published prices: tokens read from the
prompt cache are counted at 0.1 times the input price, and tokens written to it at 1.25
times. Check them against the price page before relying on the figure. For planning, a
file of 417 rows with perhaps 250 distinct after duplicates, 50 per call, is about
five calls with 20,000 input and 15,000 output tokens: **about $0.40 on Opus 5.5 and
about $0.01 on Haiku 5.5**. Those are estimates from the design, not a measured
cost. A rerun costs nothing.

**When something goes wrong:**

| What happened | What Portara does |
| --- | --- |
| The model gave no answer for a row, or a duplicate or malformed one, or the answer was cut off by the output limit (lower `batchSize`) | The row is marked `unclassified`, the reason is its note, and the rest of the batch goes on |
| The answer names a category outside your taxonomy, or an open-mode name that clashes with another place | Marked `unclassified`, with the reason |
| Confidence is below `minConfidence` | `onLowConfidence: unclassified` marks the row and the note keeps what the model proposed; `flag` keeps the answer and adds `needs-review` |
| A call fails (rate limit, server error, network) after the library's own two retries | Every row in that call is marked `unclassified` with `provider unavailable`; the run goes on with the next call, the report counts it in `failedCalls`, and the next run asks again |
| The model refuses a batch | Every row in that call is marked `unclassified`, with the refusal in the note |
| No key, or a rejected key, with rows to send | Exit `4` |
| The provider rejects the request itself (an unknown model id, a request too large) | The run stops with exit `3` and the provider's message |
| The `when` expression throws on a row | That row goes to the failed file: a bug in the recipe, not a classification result |

`portara validate` checks the shape of the step only: option names, the `send`
allow-list and at most one open-mode step. The instructions and taxonomy files are read
when `portara transform` compiles the recipe, and a missing file or a bad taxonomy exits
`3` there.

**Limits.** The runs in this section use recorded answers; what has been run against
the real API is listed in [docs/verification.md](../verification.md). There are no embeddings and no review
queue: corrections go in the rules file or the data. Replaying marked rows through the
step on a schedule waits for the run manager (M6).

### 7.18 Using a connector from a package

Some engines are not part of `portara` itself. They come in an npm package, a
**plugin**, that you install next to your recipes, and the recipe names it. Without a
plugin, `portara connectors list` shows only the 14 built-in engines (the listing in
[6](#portara-connectors-list)). Package names below that start with `@acme/` are
placeholders.

**Name the package in the recipe.** Add a `plugins:` list at the top level.
`validate`, `extract`, `auth`, `introspect` and `load` load those packages first, then look up
`source.type` and `target.type` among the built-in engines and theirs:

```yaml
version: 1
pipeline: uploads
plugins: ['@acme/portara-sftp']
source:
  id: uploads
  type: sftp
  # ...
```

The repository's own test plugin shows the whole round trip with no network. [`examples/plugin-fixture.yml`](../../examples/plugin-fixture.yml) names
`@portara-io/plugin-fixture`, which adds a `fixture` source and a `memory` target:

```bash
portara validate examples/plugin-fixture.yml
portara extract  examples/plugin-fixture.yml --out rows.ndjson
portara load     examples/plugin-fixture.yml --in rows.ndjson
```

```text
✔ examples/plugin-fixture.yml: pipeline plugin-fixture (migration) fixture:fx → memory:mem
```

`portara validate --json` lists what each plugin added (`spec` is how the recipe names it):

```json
"plugins": [
  { "spec": "@portara-io/plugin-fixture", "name": "@portara-io/plugin-fixture", "version": "0.0.0", "sources": ["fixture", "fixture-auth"], "destinations": ["memory"] }
]
```

**Install it first.** Portara never downloads anything. A package name is looked up
in `node_modules`, starting from the recipe's folder and walking up, then from the
folder you run the command in, the way Node finds a package for a script in that
folder. So install the package where your recipes are:

```bash
npm install @acme/portara-sftp      # next to the recipe, or in a parent folder
```

**Without a recipe.** `connectors list` and `draft` have no recipe to read, so give
them the package with `--plugin` (repeat it for several), or `--all-plugins` for every
installed plugin:

```bash
portara connectors list --plugin @portara-io/plugin-fixture
portara connectors list --all-plugins
portara draft ./data/jan.csv --type <id> --plugin <package> --out jan.yml
```

The listing gains an ORIGIN column, `builtin` or the package name (`origin` in
`--json`). When the engine you draft for comes from a plugin, the recipe `draft`
writes already has the `plugins:` line, naming the plugin as you gave it: a package
name as written, a `./` path rewritten relative to the `--out` file's folder, and a
plugin found by `--all-plugins` by its package name.

**What is installed, and does it load.** `portara plugins list` finds installed
plugins by a marker in their `package.json` (`"portara": { "plugin": 1 }`), without
running any of their code. `--check` loads each one on its own and shows its engines,
or its error; it exits `1` if any plugin fails, so a CI job can use it:

```bash
portara plugins list --check
```

```text
NAME                        VERSION  PATH                                     STATUS  ENGINES
@portara-io/plugin-fixture  0.0.0    node_modules/@portara-io/plugin-fixture  ok      source:fixture, source:fixture-auth, destination:memory
```

**When a plugin fails to load.** Every problem with every listed package is reported
at once, at `/plugins/<n>` (the position in the list), before anything is read or
written, and the command exits `3`. With `--plugin` the address is empty and the
message names the flag's value. `validate` still reports the recipe's other problems,
but does not report an unknown type while a plugin fails to load.

| Message (shortened) | Cause | Fix |
| --- | --- | --- |
| `plugin "@acme/portara-sftp" is not installed; install it next to the pipeline: npm install @acme/portara-sftp` | No `node_modules/@acme/portara-sftp` from the recipe's folder or the current folder upward | Run the `npm install` it names, next to the recipe |
| `plugin "sftp" is not installed; install it next to the pipeline: npm install sftp (for a local folder write ./sftp)` | A bare name where a folder next to the recipe was meant | Write the folder as `./sftp` |
| `plugin "./connectors/sftp": no package.json in /…/connectors/sftp` | A `./` path that is not a package folder | Point at the folder that holds the plugin's `package.json` |
| `plugin "x/../y" is not a valid package name or ./ path (use "name", "@scope/name", "./dir" or "../dir")` | Neither a package name nor a path starting with `./` or `../` | Write `name`, `@scope/name`, `./dir` or `../dir` |
| `/plugins/0 must be a package name or a ./ relative path, not an absolute path` | An absolute path: it would not work on another machine | Make it relative to the recipe, starting with `./` or `../` |
| `plugin "./sftp": package.json in /…/sftp declares no entry ("exports" or "main")` | The package does not say which file to load | Add `exports` (with an `import`, `node` or `default` condition) or `main` |
| `plugin "./sftp": "exports" in /…/sftp/package.json has no match for the root entry under the conditions "import", "node", "default" ("main" is not used when "exports" is present)` | `exports` exists but offers only other conditions (for example `require`), as Node would refuse it too | Add an `import` or `default` condition to the root of `exports` |
| `plugin "./sftp" failed to load (/…/index.js): <its own error>` | The plugin threw while loading, or a file it imports is missing (for example `Cannot find package '@portara-io/core'` when it was not installed) | Read the plugin's message; install what it needs, or build it |
| `plugin "./sftp" does not export portaraPlugin (/…/index.js)` | Not a Portara plugin, or the export is named differently | Export `portaraPlugin` from the entry file |
| `plugin "./sftp" has apiVersion 2, this tool supports 1; upgrade the plugin or the tool` | Built for another version of Portara (a value of the wrong type shows quoted, for example `"1"`) | Upgrade the plugin or `portara` so they match |
| `plugin "./sftp": sources[0] has an invalid manifest: /id is required` | An engine's self-description is wrong | Fix the manifest; `connector-manifest.schema.json` is the reference |
| `plugin "./sftp": source "csv" is already registered by builtin; plugins never override an engine` | The plugin reuses a built-in engine's id (or, with `plugin "…"` instead of `builtin`, one an earlier plugin in the list registered) | Rename the plugin's engine. A plugin never replaces an engine. A source and a target may share an id |
| `plugin "./main-only/." is the same package as plugin "./main-only"; list it once` | The same package listed twice, by name and by path or through a link | Keep one entry |
| `no registered connector "fixture"; this build cannot run it. If it comes from a package, add it under plugins:` | The recipe uses a plugin's engine but has no `plugins:` line for it | Add the package under `plugins:` (or `--plugin` for `draft`) |

**Developing a connector.** While you write one, point the recipe at its folder with a
path relative to the recipe file. The folder needs a `package.json` whose entry
exports `portaraPlugin`; nothing has to be published or installed:

```yaml
plugins: ['./connectors/my-source']
```

Build the plugin before running the recipe if it is written in TypeScript: the entry
the `package.json` names is the file loaded. Once it is published, replace the path
with the package name. How to write one is in the "Plugins" section of
[the engine contract](../../specs/engine-contract.md#plugins) and in
[AGENTS.md](../../AGENTS.md).

**Limits.**

- `extract`, `auth`, `introspect`, `validate` and `load` load **every** package in
  `plugins:`, so each one must be installed where they run, even one whose engine
  that command does not use. `transform` is the exception: it never loads plugins,
  so it runs on a machine where the source's plugin is not installed. `detect` does
  not load plugins either.
- A command loads only the plugins its recipe or its flags name. Installing a package
  never adds it to a run.
- **A plugin runs with Portara's permissions.** Loading it runs its code with access
  to your files, your network and the environment variables your recipes use. Install
  only packages you trust, as with any npm dependency. Validating or running a recipe
  you did not write runs the code of every package or folder its `plugins:` names,
  `portara validate` included.

## 8. What the output looks like

The ledger has four kinds of line. They are shown here shortened.

```text
{"type":"header", "runId":"…", "sourceId":"demo", "stream":{…}}
{"type":"row", "row":{"payload":{…the record…}, "meta":{"idempotencyKey":"9e4e…", "ordinal":0, …}}}
{"type":"batch", "seq":0, "rowCount":3, "cursor":{…the bookmark…}}
{"type":"end", "rows":3, "batches":1, "cursor":{…}}
```

- `payload` is the record. For a plain file it has the file's own column names, or
  the names from the `fieldMap`. For a source read through a profile it has the
  profile's common shape.
- `meta.idempotencyKey` is the receipt number. A destination should merge on it.
- `meta.raw` is the record as it was before typing, kept for audit.
- A file without an `end` line was interrupted. Rows above the last `batch` line are
  complete.

`portara transform` writes the same kind of file twice. The clean file has `row` lines.
The failed file has `failed` lines instead, each holding the record, the step that
failed it and the reason, and its `batch` and `end` lines carry a `failed` count. Both
carry the input's run id, timestamps and bookmark.

`portara load` reads the clean file and writes a failed file of the same kind: `failed`
lines for the rows the target refused, each with `stepId` `load`. The loaded copy itself
is the table or the file named in `target:`; a file target holds one row per receipt
number, with the receipt number first as `_portara_key`.

The `.portara/` folder holds working state. It is local and not committed to git.

| Path | What it holds |
| --- | --- |
| `.portara/cache/<source>/` | Raw API responses and the daily call count |
| `.portara/auth/<source>.json` | A sign-in session, for a source with an interactive sign-in |
| `.portara/rejects/<run>/<stream>.ndjson` | Rows a file engine could not read, and rows a `postgres` or `mysql` source found NULL in its cursor column |
| `.portara/profiles/<source>.json` | The profile written by `portara introspect`: shapes and counts, no values |
| `.portara/profiles/<source>.samples.json` | Only with `introspect --samples n`: a few real values per field, readable by you only |
| `.portara/stage/<run>.ndjson` | Only with `portara load --in -`: the piped input, staged for the loader's two passes and removed when the load ends |

## 9. Rules worth remembering

- **Never edit a file after it has been extracted.** A changed file is read again as
  new. Put corrections in a new export.
- **Never change the key, the source id or a field type after the first real run.**
  Receipt numbers are fixed when a record is read. Changing how they are made
  creates duplicates downstream.
- **One recipe per source.** Separate sources get separate recipes and separate
  cursor files.
- **Keep the cursor file.** It is the only thing that makes a run continue instead
  of start over.
- **Read the rejects file.** A rejected row is never lost, but it does not fix
  itself.
- **Load with `merge`, and rerun freely.** It is the one write mode that is safe to repeat. Use `append` or `replace` only when you mean them.
- **Parents before children.** Load the table that others point at first; rerun a child load with `merge` to sweep rejected rows.
- **A database cursor column never goes NULL and only moves forward.** An id, a
  sequence, a UUIDv7 or ULID, or an `updated_at` the application keeps; never a random
  UUID. Fix NULLs at the source rather than with `onError: reject`.
- **Engines do not guess while running.** If a file's layout changes, the run fails
  with a clear message. Run `portara detect` again and update the recipe.

## 10. Testing

```bash
pnpm build && pnpm typecheck && pnpm lint && pnpm format:check && pnpm test
```

Runs every package's tests. No network is used: API tests replay recorded responses.

```bash
./scripts/verify-m2.sh
```

Drives the built program the way an outside scheduler would, using only `--json`
output and exit codes. It builds sample XLSX order exports with a title block above the header, read by
the built-in `xlsx` engine with a `fieldMap` and a declared key, then checks that overlapping exports share receipt numbers, that a second run reads nothing, that a changed
file is read again on its own, and that the exit codes are right.

```bash
./scripts/verify-m2.5.sh
```

The same for M2.5. It builds a fixed-length file, an XML file, a PDF and a CSV with a
title block read through a `fieldMap`, then checks that each extracts to identical keys twice, that a run with the cursor
reads nothing, that `portara detect` finds the type of the first three on its own
without printing a value from them, and that the golden files from before M2.5 are
unchanged.

```bash
./scripts/verify-m3.sh
```

The same for M3, using `--json` and exit codes only. It drafts a recipe from a made-up
CSV through the answers file, checks it, extracts it twice with identical receipt
numbers and profiles it; drafts the same CSV again for the `csv` engine with a field
map and checks that a column nobody mapped stays out; drafts a recipe for a small REST API it starts on the
machine; shows that a sign-in method added to the REST manifest appears as a choice
with no other change; and checks the exit codes. The CSV carries a marker text, and
the script fails if the marker appears in any report, recipe or profile. It writes the
drafted recipes to [`examples/drafted/`](../../examples/drafted/).

```bash
./scripts/verify-m4.sh
```

The same for M4. It builds a 30-row orders export (`examples/transform-orders.yml`) with one record no lookup can
place, extracts it twice and checks the receipt numbers match, transforms it twice and
checks the clean file and the failed file are byte-identical, checks the counts
(30 read, 29 ok, 1 failed, 0 dropped), runs `extract --out - | transform --in -` and
compares the rows, and checks that `portara validate` accepts the example and exits `3`
when a cast is changed to one that does not exist.

```bash
./scripts/verify-m5.sh
```

The same for M5, end to end with no run manager: it extracts, transforms and loads a
30-row orders export through the quickstart recipe into Postgres twice, over an overlapping window, and checks
that the row count is stable and no receipt number appears twice; that a repeated append
is refused row by row; that a dry-run against the loaded table plans nothing; and that a
file target is byte-identical after a `replace` rerun. It needs Docker (it starts and
removes a `postgres:16` container) or `PORTARA_VERIFY_PG_URL` pointing at a throwaway
database and the `psql` program.

```bash
./scripts/verify-m5.75.sh
```

The same for M5.75, using `examples/postgres-nightly-sync.yml` on a throwaway Postgres:
it fills a 100,000-row table, extracts, transforms and merges it into a second table,
then reruns from a bookmark set 90% of the way through and checks that the overlapping
window (the bookmark less the recipe's hour of overlap) is re-read with identical receipt
numbers and that the target still holds exactly 100,000 rows. It also reads a table with
no primary key and repeated rows twice and checks the content-hash receipt numbers are
the same both times. Like `verify-m5.sh` it needs Docker or `PORTARA_VERIFY_PG_URL` (and
`psql`). MySQL sources are covered by the package tests, which start a MySQL 8 container.

```bash
./scripts/verify-m7a.sh
```

The same for M7a, with recorded answers in place of the model (no key, no Docker, no
network). It builds 30 support tickets in which a rule places five rows and the model is
asked about the other twenty-five, three seeded subjects carry a bad answer (a category
outside the taxonomy, a confidence below the threshold, a confidence of 1.7), and checks
that all 30 rows are in the clean file, 15 of them marked `unclassified` with the right
reason and `needs-review`, and none in the failed file. A rerun makes no model call and
writes a byte-identical file. A copy of the recipe without a taxonomy writes
`categories.discovered.yml`, which parses as a taxonomy and runs when referenced as one.
A `send` that names `raw` is refused with exit `3`, and a run with neither a key nor
recorded answers exits `4`.

```bash
PORTARA_PERF=1 pnpm --filter @portara-io/connector-files test
PORTARA_PERF=1 pnpm --filter @portara-io/transform test
```

Add the memory tests: one million rows read by the file engine, and one million
ledger rows through a map, a filter and a rules step, each under a fixed memory limit.
They take about a minute each and write a large temporary file, so they need free disk
space.

## 11. Plain words, technical words

| Plain word | Technical word |
| --- | --- |
| Recipe | Pipeline YAML, checked by `portara validate` |
| Receipt number | `idempotencyKey` |
| Bookmark | `cursor`, kept in the cursor file |
| List of files already read | `file-watermark` cursor |
| Ledger | NDJSON staging file |
| Checkpoint line | `batch` record |
| Engine | `SourceEngine` |
| Profile | A package that specializes an engine for one source |
| Rulebook | The contract in `@portara-io/core` |
| An engine's self-description | `ConnectorManifest`, shown by `portara connectors list --json` |
| Rejects file | Rows a file engine could not read, or rows a database source found NULL in its cursor column: `.portara/rejects/<run>/<stream>.ndjson` |
| Cursor column | `cursorField` of a `postgres` or `mysql` source: the column the keyset bookmark is read from; sortable and never NULL |
| Keyset bookmark | `cursor: { kind: "keyset" }`: the last cursor-column value read; the next run starts at it, inclusive |
| Query source | A `postgres` or `mysql` source with `query:` (a `SELECT`) instead of `table:`; needs a `stream` name |
| Field map | `fieldMap`: the part of the recipe that names the output fields and where each comes from |
| Plugin | An npm package (or a local folder) that exports `portaraPlugin` with more engines; a recipe names it under `plugins:` |
| Built in | An engine compiled into `portara` (`origin: builtin` in `connectors list`) |
| Fixed-length file | `type: flr`: text where each field sits at fixed character positions |
| Row anchor | `rowAnchor`: the PDF column that is filled on the first line of a row |
| Interview | `portara draft` |
| Answers file | `--answers`: a JSON file of `{ "<address>": answer }` |
| Source profile | `.portara/profiles/<sourceId>.json`, written by `portara introspect` |
| Hint | `x-portara` on a manifest schema node: tells `draft` to ask for a secret as `${env.NAME}`, or to offer the columns |
| Sign-in session | What `portara auth login` stores under `.portara/auth/` for a source with an interactive sign-in or consent step; renewed with `portara auth login` when it expires |
| Backfill | `portara extract --since`: start from a given date and ignore the bookmark for that read |
| Hold tray | `row_exceptions` table (M6) |
| Run manager, foreman | The binder (M6, optional) |
| Failed file | The failed stream: NDJSON written by `portara transform` to `--failed` (default `<out>.failed.ndjson`), with `failed` lines; `portara load` writes one too (default `<in>.load-failed.ndjson`, rows with `stepId` `load`) |
| Clean file | The `--out` NDJSON written by `portara transform`: the records that passed every step |
| Step | One entry of the `transforms:` list: `map`, `filter`, `derive`, `lookup`, `rules` or `script`. Its id in a report is `<position>:<kind>`, for example `2:lookup` |
| Rules file | A YAML file of `when` / `set` rules, named by a `rules` step instead of writing them inline |
| Expression | The small formula a `filter`, `derive`, `map` (`expression`) or rule (`when`) evaluates over one record: fields, operators, helpers; nothing else is reachable |
| Helper | One of `lower`, `upper`, `trim`, `length`, `number`, `abs`, `contains`, `startsWith`, `endsWith`, `matches`, chained with `\|` or called as a function |
| Dropped record | A record a `filter` (or a script) left out without failing it: counted in the report, in neither output file |
| Guard rule, catch-all | In `rules`: a first rule that matches what an earlier step already set, and a last `when: 'true'` that matches the rest |
| Snapshot | A file a scheduled script writes from a database table before the transform runs, so a `script` step can match against the table without querying it |
| Step catalog | `transformCatalog` in `@portara-io/transform`: the steps and their options, which `portara validate` checks the recipe against |
| Target | The `target:` block: where `portara load` records the clean file (`postgres`, `mysql`, `ndjson`, `csv` or `json`) |
| Destination | `DestinationConnector`: the engine behind a target type |
| Write mode | `write.mode`: `merge` (upsert on the receipt number, the safe rerun), `append` or `replace` |
| Managed DDL | `ddl: managed`: the engine creates and widens the table; `--dry-run` prints the exact SQL |
| Key column | `_portara_key`: the column holding the receipt number in every target |
| Never re-keys | A transform changes a record's content, never its receipt number or `meta` |
| Profile map | The mapping inside a profile that turns the source's raw record into the profile's common shape, before the receipt number |
| Effective schema | The column types `portara load` decides in its first pass over the clean file |
| `llm-classify` | The step that asks a Claude model to place rows in a taxonomy |
| Taxonomy | The closed list of categories the model may answer from: `taxonomy:` file, up to three levels (group, category, detail) |
| Open mode | `llm-classify` with no `taxonomy:`: the model proposes names and the step writes `categories.discovered.yml` for you to review |
| Confidence | `categoryConfidence`: the model's own 0 to 1 estimate of an answer; below `minConfidence` the answer is not trusted |
| Unclassified | `categoryMethod: unclassified`: a row the model could not place; kept in the clean file with `needs-review`, never dropped |
| Prompt version | `promptVersion`: bump it to throw away cached model answers |
| Cache (model answers) | One small file per question under `<work-dir>/llm-cache/`, keyed on model, prompt version, instructions plus taxonomy, and the fields sent |
| Provider | The code that talks to the model API (`@portara-io/llm`); `PORTARA_LLM_FIXTURE` swaps in recorded answers |

## 12. Where to read more

- [portara-in-plain-english.md](portara-in-plain-english.md), the short tour: each
  machine in simple words, one worked example, and the next step after each
- [file-source-yaml.md](file-source-yaml.md), how to write a file recipe by hand
- [building-a-connector.md](building-a-connector.md), how to write a connector plugin
- The decision records in [specs/adr/](../../specs/adr/):
  [ADR-0001](../../specs/adr/0001-autonomous-engines.md) (autonomous engines),
  [ADR-0002](../../specs/adr/0002-npm-scope.md) (the npm scope),
  [ADR-0003](../../specs/adr/0003-profile-packages.md) (profile packages),
  [ADR-0004](../../specs/adr/0004-standalone-transform-and-load.md) (standalone
  transform and load),
  [ADR-0005](../../specs/adr/0005-sql-source-engine.md) (the SQL source engine),
  [ADR-0006](../../specs/adr/0006-m7-in-two-phases.md) (classification with a model) and
  [ADR-0007](../../specs/adr/0007-plugin-loading.md) (plugin loading)
- [The engine contract](../../specs/engine-contract.md),
  [the ledger format](../../specs/ndjson-format.md) and
  [the `.portara/` layout](../../specs/staging-format.md)
- [The draft protocol](../../specs/draft-protocol.md) and
  [the Source Profile](../../specs/source-profile.md)
- [AGENTS.md](../../AGENTS.md), how to add an engine or a profile
- [docs/verification.md](../verification.md), what has been proven and how
- [examples/](../../examples/), runnable recipes

## Updating this guide

Do this at the end of every milestone, in the same change as the milestone's other
documentation.

1. Change the "Covers" line and the date at the top.
2. Update the table and the two lists in [Where things stand](#2-where-things-stand).
   Move anything now built out of "What does not exist yet".
3. Add or extend the engine's section in [The engines](#4-the-engines). Replace the
   "not built" placeholder for that milestone.
4. Add any new command or option to [The commands](#6-the-commands), copied from the
   command's own `--help`.
5. Add a how-to for the new capability, with output taken from a real run.
6. Run every command shown in this guide again and correct anything that changed.
7. Add new terms to the word table.
8. Bring the illustrated page up to date as well, or correct the note about it at
   the top of this guide.
