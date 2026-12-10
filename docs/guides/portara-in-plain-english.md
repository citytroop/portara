# Portara in plain English

A tour of every machine in Portara: what it is, why it exists, how to drive it,
and where to go next. No jargon — where a technical term is unavoidable it is
introduced once, in brackets, so you can find it again in
[the full guide](overview-and-how-to.md).

Covers what is built as of 2026-12-10. The last machine, the run manager, is
described honestly as "not built yet".

---

## The whole journey

Portara moves records — orders, customer rows, anything tabular —
from where they are to where you want them, in separate steps that each do one
job:

```
 write the recipe  →  pull the data  →  clean it  →  record it
 (recipe writer)      (file, API or      (cleaner)    (recorder)
                       database reader)
```

Each step is a separate command. Each command reads a small **recipe** (a YAML
file that says where the data lives and what to do with it), does its one job,
and writes its result to an ordinary file. The next command picks that file up.
Nothing is hidden in a database; you can open every in-between file in a text
editor and look at it.

Because the steps are separate, you can run them by hand, from a shell script,
from cron, or from a tool like n8n — Portara does not care who calls it.

### Five words used on this page

| Word | Meaning |
|---|---|
| **Recipe** | The YAML file a command reads. One recipe describes one source and what to do with its rows. (Technical name: pipeline.) |
| **Record file** | The file the machines pass between them: plain text, one record per line. (Technical name: NDJSON.) |
| **Fingerprint** | A stable ID stamped on every record when it is first read, so reading the same data twice never creates duplicates. (Technical name: idempotency key.) |
| **Failed file** | Where bad rows go. A row that cannot be processed is set aside with a note saying what went wrong — it never halts the run. |
| **Bookmark** | What a run leaves behind so the next run can continue where this one stopped, instead of starting over. (Technical name: cursor.) |

---

## 1. The recipe writer (`portara detect`, `portara draft`, `portara introspect`)

Every machine is driven by a recipe, and writing one by hand means knowing
column names, date formats, decimal separators and so on. The recipe writer
does that homework for you. You show it a sample of your data — a CSV export, a
saved API response — and it proposes the recipe, asks you only the questions it
genuinely cannot answer itself, checks the result, and even test-drives it
against your sample before saving. It never guesses silently: anything it is
unsure about becomes a question, not an assumption.

It has three commands. `detect` takes one look at a file and proposes the
source part of a recipe. `draft` runs the full interview and writes a complete,
checked recipe. `introspect` is the reverse direction: given a finished recipe,
it writes a profile of the source — what columns exist, their types, how many
values are empty — without copying any actual values anywhere.

### Try it

Point `detect` at any data file. The repository ships a small one, ten made-up
orders from a shop:

```bash
node apps/cli/dist/bin.js detect examples/quickstart/orders.csv
```

```
# proposed source block (csv)
source:
  id: <your-source-id>
  type: csv
  path: examples/quickstart/orders.csv
  options:
    delimiter: ","
    headerRow: 1
  fields:
    order_id:
      type: integer
    ordered_on:
      type: date
      pattern: yyyy-MM-dd
    unit_price:
      type: decimal
  key:
    fields:
      - order_id

findings:
  /options/delimiter           ","  (confidence 1)
  /fields/ordered_on/type      "date"  (confidence 1)
  ...
questions: none
```

It found the delimiter, typed the columns it was sure of, and suggested
`order_id` as the fingerprint column — each with a confidence score, and a
`questions:` list for anything it could not decide.

For the full interview, give `draft` the sample and say what kind of source it
is (`connectors list` shows the choices):

```bash
node apps/cli/dist/bin.js connectors list
node apps/cli/dist/bin.js draft examples/quickstart/orders.csv --type csv --out my-orders.yml
```

It asks its questions in the terminal, validates the answers, runs a trial
extraction against your sample, and writes `my-orders.yml` only when everything
passes.

### Next step

You now have a recipe. Hand it to the machine that matches your source: the
**file reader** (section 2) or the **API reader** (section 3). At any time you
can sanity-check a recipe with:

```bash
node apps/cli/dist/bin.js validate my-orders.yml
```

---

## 2. The file reader (`portara extract` on a file recipe)

Most data arrives as files: a CSV exported from a shop system, an Excel sheet,
a JSON dump, even a PDF with a table in it. The file reader opens the file the
recipe describes, reads it row by row, stamps every row with its fingerprint and
a little context (where it came from, when it was read), and writes the rows to
a record file. It also leaves a bookmark — the file's name, size and content
signature — so running it again tomorrow skips files it has already read.

It reads CSV, Excel (`xlsx`), JSON, fixed-width text (`flr`), XML and
text-based PDF. When the columns of a file are not the fields you want, a
`fieldMap` in the recipe renames and reshapes them as they are read — no code.
A reader for a format that is not built in comes as a separate package, a
*plugin*, which a recipe names on a `plugins:` line;
`connectors list --plugin <package>` shows what a package adds.

### Try it

The repository ships a runnable example: the ten orders of section 1 and a
recipe for them, `examples/quickstart/pipeline-to-file.yml`. One order is
cancelled and one has the quantity `two` instead of a number. From the
repository root, extract it:

```bash
node apps/cli/dist/bin.js extract examples/quickstart/pipeline-to-file.yml --out out/quickstart/orders.ndjson
```

```
✔ examples/quickstart/pipeline-to-file.yml: shop-export (csv) run 01M9GSHR7C…
  shop-export  10 rows  1 batches → out/quickstart/orders.ndjson  cursor file-watermark [...]
  total  10 rows  1 batches in 25ms  files 1 matched / 1 read / 0 skipped · rows 10 emitted / 0 rejected
```

Ten rows went into `orders.ndjson`, each line one record you can read with your
own eyes. A row the file reader cannot parse at all goes to a rejects file and
is counted — never silently skipped.

### Next step

Feed `orders.ndjson` to the **cleaner** (section 4). Or, if the raw rows are
already exactly what you need, hand it straight to the **recorder** (section 5)
to write it to its destination.

---

## 3. The API reader (`portara extract` on an API recipe, plus `portara auth`)

When the data lives behind a web API instead of in a file, this machine makes
the calls for you: it signs in the way the API demands, turns pages of results
until there are none left, respects the API's speed limits, and writes the same
kind of record file the file reader writes — fingerprints, bookmark and all.
Downstream machines cannot tell the difference, which is the point.

Two things make it pleasant to live with. First, some APIs require a person
to approve access in a browser every so often; for a connector with such a
step, `portara auth` walks that approval and stores the session, and an expired
session stops the run with instructions instead of looping forever. Second, every raw response is cached
on disk, so while you fiddle with your recipe you are not burning through an
API's daily call allowance — repeat runs replay from the cache.

### Try it

The engine is `rest`, and it works with any API that returns JSON: the recipe
says how to sign in (an API key, a bearer token and so on), how the pages are
turned and where the records sit in each response. `examples/rest-generic.yml`
is a recipe to start from; it points at a placeholder address, so copy it, put
your own API's address in, and give the token in the environment:

```bash
API_TOKEN=… node apps/cli/dist/bin.js validate my-api.yml
API_TOKEN=… node apps/cli/dist/bin.js extract my-api.yml --out customers.ndjson --cursor-file cursors.json
```

The report at the end shows rows, cache hits (how many calls were answered
from disk) and the bookmark. The first run reads everything from the start date
in the recipe; later runs, given the same `--cursor-file`, fetch only what is
new. The `rest` engine signs in from the recipe alone, so it never needs
`portara auth`; a connector for one particular API, with its own browser
approval, comes as a plugin package.

### Reading a database table instead

The same command reads a Postgres or MySQL table, or a `SELECT`, when the recipe
says `type: postgres` or `type: mysql`. It opens a read-only snapshot, so it
cannot change the database it is reading, and its bookmark is the last row of
each page rather than a date. See `examples/postgres-nightly-sync.yml` and
section 4.6 of the [overview and how-to](overview-and-how-to.md#46-source-sql-engine-m575).

### Next step

Same as the file reader: the record file goes to the **cleaner**, and the
bookmark (saved with `--cursor-file`) lets the next run fetch only what is new.

---

## 4. The cleaner (`portara transform`)

Raw data is rarely the data you want: amounts arrive as text like
`"1.234,56"`, dates in the source's own format, descriptions screaming in
capitals with no category. The cleaner reads a record file, applies the cleaning rules
written in the recipe, and writes two files: the clean records, and a failed
file holding every row it could not clean, each with a note naming the step
that rejected it. One bad row never stops the other ten thousand.

The rules live under `transforms:` in the recipe and read almost like English:
*map* renames and converts fields (text to proper numbers and dates), *filter*
drops rows you do not want, *derive* computes new fields, *lookup* enriches
rows from a small table, *rules* categorises ("description contains tesco →
groceries", first match wins), and *script* is the escape hatch for logic the
others cannot express. (One optional extra step, `llm-classify`, asks an AI
model to categorise the rows your rules left over.) Two guarantees hold no matter what the rules say: the
fingerprint stamped at extraction is never changed, and cleaning the same
input twice gives byte-for-byte the same output — so re-running is always safe.

### Try it

Continuing from section 2's extract:

```bash
node apps/cli/dist/bin.js transform examples/quickstart/pipeline-to-file.yml --in out/quickstart/orders.ndjson --out out/quickstart/clean.ndjson
```

```
✔ examples/quickstart/pipeline-to-file.yml: quickstart-orders transform run 01M9GSHRJ8…
  main  10 read → 8 ok · 1 failed · 1 dropped  1 batches → out/quickstart/clean.ndjson
  steps  0:filter 1 dropped · 1:map 1 failed · 2:derive 0
  failed → out/quickstart/clean.failed.ndjson  cursor file-watermark [...]  in 20ms
```

Open the two outputs: in `clean.ndjson`, order 1001 now has `quantity: 2` as a
real number and a new `total: 39.8`, and the cancelled order is gone, dropped by
the filter; in `clean.failed.ndjson` sits the order whose quantity was `two`,
with the note `cast failed: quantity is not a integer` — that row was set aside
for a human.

### Next step

Hand the clean file to the **recorder** (section 5), which records it in its
destination: the chain is now `extract → transform → load` end to end. What
comes next is the optional run manager (section 6). The commands also pipe directly into
each other (`extract … --out - | transform … --in -`) for one-command runs.

---

## 5. The recorder (`portara load`)

This is the final step: take the clean record file and record it somewhere
that matters — a table in Postgres or MySQL, or simply another file (NDJSON,
CSV or JSON). The recipe's `target:` block says where. Its crucial promise is
the *merge* write: it is a true upsert on the receipt number, so rows already
there are replaced, never duplicated, and loading the same file twice leaves
exactly the same result. That is what makes the whole chain safe to re-run
from the top whenever you are unsure.

It can first show its plan without touching anything (`--dry-run`, which for a
database prints the exact SQL it would run), and a row the destination refuses
does not stop the load: it goes to a separate rejected-rows file, like the
cleaner's failed file.

### Try it

Continuing from section 4, with a CSV file as the destination so no database is
needed:

```bash
node apps/cli/dist/bin.js load examples/quickstart/pipeline-to-file.yml --in out/quickstart/clean.ndjson
```

```
✔ examples/quickstart/pipeline-to-file.yml: quickstart-orders load run 01M9GSHS7S…
  main  8 read → 8 written · 0 rejected  1 batches → csv ./out/quickstart/orders-clean.csv (merge)
  failed → out/quickstart/clean.load-failed.ndjson  cursor file-watermark [...]  in 21ms
```

Run it a second time: the report says 8 written again and
`out/quickstart/orders-clean.csv` still holds eight rows. The same journey into
a Postgres table is the quickstart in the [README](../../README.md#quickstart),
and every option is in section 7.13 of the
[overview and how-to](overview-and-how-to.md#713-load-a-clean-file).

### Next step

The first full proof is exactly the journey on this page, run twice on
overlapping data, into Postgres, with stable counts and zero duplicates —
driven by a plain shell script (`scripts/verify-m5.sh`). What comes next is the
optional run manager (section 6).

---

## 6. The run manager (the "binder") — not built yet (M6), optional by design

Everything above works with no memory between runs beyond the bookmark files
you keep yourself. The run manager is for when you want Portara itself to keep
the books: resume a crashed run from the last safe point, keep a tidy table of
every failed row with retry and write-off, reconcile counts against the
source, run on a schedule, and operate a continuous *sync* instead of a
one-off migration.

It is deliberately optional. The chain of sections 1–5 must always work with
nothing but files between the steps — the run manager only adds comfort on
top. If you never need it, you never install a database.

---

## Checking your work, scripting, and when things fail

- **`validate` before you run.** `node apps/cli/dist/bin.js validate my.yml`
  checks a recipe — including the cleaning rules — and points at the exact
  line of any mistake.
- **Every command speaks machine too.** Add `--json` and the report becomes a
  single JSON document with stable fields, made for scripts.
- **Exit codes are a contract**: `0` worked · `1` run failed · `2` you called
  it wrong (bad path, bad flag) · `3` the recipe or input file is invalid ·
  `4` sign-in needed (run `portara auth`). A cron job or n8n node can branch
  on these alone.
- **Bad rows are data, not errors.** Rejected and failed rows land in their
  own files and in the report's counts; the exit code stays `0`. A failure
  that stops the run (exit `1`–`4`) always says why and, where it can, what to
  do about it.

## Where to go deeper

- [The full guide](overview-and-how-to.md) — every command, every option, the
  same journey with all the detail.
- [Writing a file recipe by hand](file-source-yaml.md) — when you'd rather not
  use the interview.
- [examples/](../../examples/) — runnable recipes, including
  `quickstart/pipeline-to-file.yml` used on this page.
- `bash scripts/verify-m4.sh` — the self-contained proof of the whole
  extract → transform chain, if you just want to watch it all work.
