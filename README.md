# Portara

Portara is a command-line tool that moves data from one place to another, once (a migration) or again and again (a sync). It reads files, REST APIs and SQL databases, cleans the rows with steps you declare in a YAML file, and writes them to a SQL database or a file. Each stage is a separate command that reads and writes plain files, so cron, a CI job or any orchestrator can run it.

## Status

Pre-release. Nothing is published to npm yet: you clone this repository and build it. Configuration and output formats may still change before the first release. [docs/verification.md](docs/verification.md) records what has been proven and how.

## Quickstart

You need Node.js 22.12 or later (`.nvmrc` pins 22.22.2), pnpm 10, and Docker for the Postgres step.

```bash
git clone https://github.com/citytroop/portara.git
cd portara
pnpm install
pnpm build
```

The command-line tool is now at `apps/cli/dist/bin.js`. This page runs it as `node apps/cli/dist/bin.js`. (`npx portara` is not this project: an unrelated package owns that name.)

The example in [examples/quickstart/](examples/quickstart/) loads [orders.csv](examples/quickstart/orders.csv), ten made-up orders, into a Postgres table. One order is cancelled and one has the quantity `two` instead of a number. [pipeline.yml](examples/quickstart/pipeline.yml) says what to read, how to clean it and where to write it.

**1. Start a throwaway Postgres** and put its address in `PG_URL`, which the pipeline file refers to. Set it before the first command: every command checks the whole pipeline file.

```bash
docker run -d --name portara-quickstart -e POSTGRES_PASSWORD=portara -p 127.0.0.1:55432:5432 postgres:16
export PG_URL=postgres://postgres:portara@127.0.0.1:55432/postgres
```

**2. Extract** the CSV into an NDJSON file (one JSON object per line). Run every command from the repository root: paths in the pipeline file are relative to the folder you run from.

```console
$ node apps/cli/dist/bin.js extract examples/quickstart/pipeline.yml --out out/quickstart/orders.ndjson
✔ examples/quickstart/pipeline.yml: shop-export (csv) run 01M9GQHYEZ0ER4G30J01RKJ7TS
  shop-export  10 rows  1 batches → out/quickstart/orders.ndjson  cursor file-watermark […]
  total  10 rows  1 batches in 25ms  files 1 matched / 1 read / 0 skipped · rows 10 emitted / 0 rejected
```

**3. Transform**: drop the cancelled order, turn text into numbers, add a `total` column.

```console
$ node apps/cli/dist/bin.js transform examples/quickstart/pipeline.yml --in out/quickstart/orders.ndjson --out out/quickstart/clean.ndjson
✔ examples/quickstart/pipeline.yml: quickstart-orders transform run 01M9GQHYSP3WGA4P23F9ENS4HG
  main  10 read → 8 ok · 1 failed · 1 dropped  1 batches → out/quickstart/clean.ndjson
  steps  0:filter 1 dropped · 1:map 1 failed · 2:derive 0
  failed → out/quickstart/clean.failed.ndjson  cursor file-watermark […]  in 18ms
```

The order with quantity `two` did not stop the run. It is in `clean.failed.ndjson` with the reason (`cast failed: quantity is not a integer`), and the other rows carried on.

**4. Load** the clean rows. The table does not exist yet, so the load creates it. Add `--dry-run` to see the SQL without running it.

```console
$ node apps/cli/dist/bin.js load examples/quickstart/pipeline.yml --in out/quickstart/clean.ndjson
✔ examples/quickstart/pipeline.yml: quickstart-orders load run 01M9GQHZ492CEZHC5FXHD96CMQ
  main  8 read → 8 written · 0 rejected  1 batches → postgres public.orders (merge)
  ddl  1 statement
    CREATE TABLE "public"."orders" ("_portara_key" text PRIMARY KEY, "country" text, "customer" text, "order_id" bigint, "ordered_on" text, "quantity" bigint, "status" text, "total" double precision, "unit_price" text)
  failed → out/quickstart/clean.load-failed.ndjson  cursor file-watermark […]  in 45ms
```

**5. Look at the table.**

```console
$ docker exec portara-quickstart psql -U postgres -c 'select order_id, customer, quantity, unit_price, total, status from orders order by order_id'
 order_id |    customer     | quantity | unit_price | total | status
----------+-----------------+----------+------------+-------+---------
     1001 | Ada Brook       |        2 | 19.90      |  39.8 | shipped
     1002 | Ben Okoro       |        1 | 249.00     |   249 | shipped
     1003 | Chloe Marin     |        3 | 7.50       |  22.5 | shipped
     1005 | Elena Rossi     |        4 | 12.25      |    49 | shipped
     1007 | Grace Lindqvist |        1 | 89.99      | 89.99 | pending
     1008 | Hugo Almeida    |        6 | 4.50       |    27 | shipped
     1009 | Ines Novak      |        2 | 15.00      |    30 | pending
     1010 | Jonas Weber     |        1 | 120.00     |   120 | shipped
(8 rows)
```

**6. Load again.** The write mode is `merge`, an upsert: a row whose key is already in the table is updated, not added. The report says 8 written and the table still holds 8 rows.

```console
$ node apps/cli/dist/bin.js load examples/quickstart/pipeline.yml --in out/quickstart/clean.ndjson
  main  8 read → 8 written · 0 rejected  1 batches → postgres public.orders (merge)
$ docker exec portara-quickstart psql -U postgres -c 'select count(*) from orders'
     8
```

Clean up with `docker rm -f portara-quickstart` and `rm -rf out/quickstart`.

**No database?** Run the same three commands with [examples/quickstart/pipeline-to-file.yml](examples/quickstart/pipeline-to-file.yml). It needs no Docker and no `PG_URL`, and writes the eight clean rows to `out/quickstart/orders-clean.csv`. Loading twice leaves eight rows there too.

## How it works

A pipeline file (YAML) has a `source:` block, an optional `transforms:` list and a `target:` block. Three commands each do one job:

| Command     | Reads                          | Writes                                              |
| ----------- | ------------------------------ | --------------------------------------------------- |
| `extract`   | the source                     | an NDJSON file of rows                              |
| `transform` | that NDJSON file               | a clean NDJSON file, and a file of failed rows      |
| `load`      | the clean (or extracted) file  | the target table or file, and a file of rejected rows |

- **Reruns do not duplicate.** At extraction every row gets an idempotency key: a stable identifier, built from the key fields you declare or from a hash of the row's content. A `merge` load upserts on that key, so running the same data again, or an overlapping time window, changes nothing.
- **A bad row never stops a batch.** A row that fails a transform or that the target refuses goes to a separate failed file with the reason. `exceptions.maxRowErrors` aborts a run that fails too many.
- **Sync as well as migration.** Sources report a cursor (a bookmark of how far they read). `extract --cursor-file` saves it, so the next run continues from there.
- **No hidden state between stages.** The files are the interface. You can inspect them, keep them, or replace a stage with your own program.

Other commands help before the first run: `validate` checks a pipeline file, `detect` proposes a `source:` block from a sample file, `draft` writes a pipeline by asking questions, `introspect` profiles a source without storing its values, and `connectors list` shows every engine and its options.

## What is built in

| Type       | As a source                                         | As a destination                         |
| ---------- | --------------------------------------------------- | ---------------------------------------- |
| `csv`      | delimited text files                                | CSV file                                 |
| `xlsx`     | one sheet of an Excel workbook                      |                                          |
| `json`     | a JSON array or NDJSON file                         | JSON file (one array)                    |
| `ndjson`   | (read with `json`)                                  | NDJSON file                              |
| `flr`      | fixed-length record files                           |                                          |
| `xml`      | one record per repeated element                     |                                          |
| `pdf`      | tables in PDFs that have a text layer               |                                          |
| `rest`     | JSON REST APIs: declared auth, pagination, windows  |                                          |
| `postgres` | a table or a query                                  | table, created and widened as needed     |
| `mysql`    | a table or a query                                  | table, created and widened as needed     |

Destinations support the write modes `append`, `merge` and `replace` (the `json` file has no `append`).

Transform steps: `map` (rename, cast, default, compute), `filter`, `derive` (computed fields), `lookup` (a value from a table), `rules` (first match wins) and `script` (your own JavaScript). The [operator guide](docs/guides/overview-and-how-to.md#714-how-to-transform-every-step-with-an-example) shows each one with an example.

There is also an optional AI step, `llm-classify`, which asks a Claude model to put each row into a category from a list you write. It needs an Anthropic API key, sends only the fields you list, and caches answers so a rerun makes no calls. Nothing else in Portara calls a model.

## Connectors as plugins

A connector is a source or destination engine. Those above ship with the tool; any other lives in its own npm package, and a pipeline loads it by naming the package under `plugins:`. A plugin cannot replace a built-in engine. [docs/guides/building-a-connector.md](docs/guides/building-a-connector.md) explains how to write one, and [examples/connector-example/](examples/connector-example/) is a small working package to copy.

## For AI coding agents

Every command takes `--json` and prints a machine-readable report. Exit codes are stable: `0` ok, `1` error, `2` usage or unreadable input, `3` invalid configuration, `4` authentication required. `connectors list --json` returns each engine's manifest with a JSON Schema of its options, and the pipeline schema is in [packages/core/schemas/](packages/core/schemas/). Start with [AGENTS.md](AGENTS.md), then [docs/guides/file-source-yaml.md](docs/guides/file-source-yaml.md) to write a pipeline from a sample file, and the [connector guide](docs/guides/building-a-connector.md) to add an engine.

## Documentation

- [docs/guides/portara-in-plain-english.md](docs/guides/portara-in-plain-english.md): the short tour
- [docs/guides/overview-and-how-to.md](docs/guides/overview-and-how-to.md): the full operator guide, every command and option
- [docs/guides/file-source-yaml.md](docs/guides/file-source-yaml.md): writing a pipeline file from a sample file
- [docs/guides/building-a-connector.md](docs/guides/building-a-connector.md): writing a connector plugin
- [specs/](specs/): the engine contract, the NDJSON format and the design decisions
- [examples/](examples/): pipeline files to start from
- [docs/verification.md](docs/verification.md): what has been proven, and how

Until the packages are on npm, `bash scripts/pack-all.sh` packs each one into a tarball under `dist-packs/`, so a separate project can install them. A private plugins repository builds against these tarballs; keep that script working.

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md). Report a vulnerability as [SECURITY.md](SECURITY.md) describes, not in a public issue.

## Licence

Apache-2.0. Copyright 2026 Dimitris Magdalinos. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
