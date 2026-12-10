# The draft protocol

How a program drives `portara draft`: questions out as JSON, answers in from a file.
The terminal interview uses the same protocol; it asks the questions itself and feeds
the answers back.
`--json` is an API: fields are added, never renamed or removed.

## One call

```
portara draft [<sample-file>] [--type <id>] [--sample-response <file>] [--answers <file>]
              [--out <pipeline.yml>] [--all] [--trial] [--no-trial] [--sample-rows <n>]
              [--work-dir <path>] [--json]
```

With `--json`, or when standard input or output is not a terminal, `draft` computes
the draft once, prints the report and stops. The command is **stateless**: every call
recomputes the draft from the sample (or `--sample-response`), the pre-fill and the
answers file. Nothing is remembered between calls; an agent keeps the answers file and
calls again.

## The response

```jsonc
// portara draft statement.csv --type csv --json
{
  "ok": true,
  "status": "needs-answers",            // or "complete"
  "engine": { "type": "csv", "interface": "file" },
  "questions": [
    { "property": "/source/fields/Date/pattern", "kind": "choice", "required": true,
      "message": "every date fits more than one pattern",
      "options": [{ "value": "dd/MM/yyyy" }, { "value": "MM/dd/yyyy" }] },
    { "property": "/pipeline", "kind": "text", "required": true,
      "message": "Pipeline name", "default": "statement" }
  ],
  "answered": 7,
  "pipeline": { "version": 1, "source": { "type": "csv", "path": "statement.csv", "options": { "delimiter": "," }, "fields": { } } },
  "validation": { "ok": false, "errors": [ { "path": "/pipeline", "message": "is required", "keyword": "required" } ] }
}
```

| Field          | Present                         | Meaning                                                                                                                                                                                   |
| -------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ok`           | always                          | `false` only for a usage or input error, an engine failure, or an API trial whose credential variable is unset (`errors` then says why)                                                   |
| `status`       | when `ok`                       | `needs-answers`, `complete`, or `invalid` (terminal only, after five rounds)                                                                                                              |
| `engine`       | once the engine is known        | `{ type, interface?, domain? }`                                                                                                                                                           |
| `questions`    | when `ok`                       | The open questions; `[]` when complete                                                                                                                                                    |
| `answered`     | when `ok`                       | How many answers were applied                                                                                                                                                             |
| `pipeline`     | when `ok`                       | The pipeline document so far, partial while incomplete, so an agent sees what is settled                                                                                                  |
| `validation`   | when `ok`                       | `{ ok, errors? }`: the same issues `portara validate` reports. `ok: false` with no errors while questions are still open                                                                  |
| `prefill`      | once the engine is known        | `{ source: detect \| sample-response \| none, notes }`. A note says what could not be pre-filled; never a value                                                                           |
| `yaml`         | only when `complete`            | The rendered recipe, starting `# drafted by portara draft on <date>` (UTC); never present otherwise                                                                                       |
| `trial`        | when complete and a trial ran   | `{ rows, rejected, distinctKeys, rejects: [{ row, column?, reason }] }`; no values                                                                                                        |
| `notes`        | when there is something to note | Observations that are not errors, e.g. the chosen key is not unique in the sample                                                                                                         |
| `out`          | when written                    | The path given to `--out`; written only when `complete`                                                                                                                                   |
| `errors`       | when `ok` is `false`            | `[{ path, message, keyword }]`                                                                                                                                                            |
| `instructions` | with exit `4`                   | How to fix it, e.g. `Run: portara auth <pipeline.yml>`, when an API trial has no session                                                                                                  |

No field ever carries a value from the sample, the sample response or the answers
file. The answers file is not echoed.

## Question

```ts
interface Question {
  property: string                      // JSON pointer in the pipeline document
  message: string                       // the schema description, the detection's message, or the validation error
  kind: 'text' | 'number' | 'boolean' | 'choice' | 'secret' | 'column' | 'columns' | 'map' | 'raw'
  options?: { value: JsonValue; label?: string; description?: string; interface?: string; domain?: string }[]
  default?: JsonValue                   // a pre-fill below confidence 1, or the schema default
  confidence?: number                   // of the default, when it came from detection or a sample response
  required: boolean
  group: 'engine' | 'identity' | 'source' | 'auth' | 'pagination' | 'streams' | 'fields' | 'fieldMap' | 'key' | 'incremental' | 'other'
}
```

`property` is the same address `portara validate` reports, so an agent that reads
`validate --json` reads this.

| Kind                        | Answer                                                                          | Terminal prompt                                                                                          |
| --------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `text`, `number`, `boolean` | The value                                                                       | A line, with the default shown                                                                           |
| `choice`                    | One of `options[].value`                                                        | A numbered list                                                                                          |
| `secret`                    | `${env.NAME}`, exactly                                                          | The message explains the form; prompt `${env.NAME}> `; Enter or any other form asks again                |
| `column`                    | A column name from the sample                                                   | A numbered list of the sample's columns; any other name is accepted                                      |
| `columns`                   | A list of column names                                                          | The same, comma-separated                                                                                |
| `map`                       | A `fieldMap` expression: a column name or one operation object                  | Column, then "operation: none / negate / first / concat / lookup / capture / const", then its parameters |
| `raw`                       | Any JSON value                                                                  | A line, parsed as JSON                                                                                   |

`group` orders the terminal conversation and lets an agent present questions by topic.
It follows from the pointer: `/source/type` is `engine`; `/pipeline` and `/source/id`
`identity`; `/source/auth…` `auth`; `/source/pagination…` `pagination`;
`/source/streams…` `streams`; `/source/fields…` `fields`; `/source/fieldMap…`
`fieldMap`; `/key…` `key`; `/incremental…` `incremental`; anything else under
`/source` `source`; the rest `other`.

## The answers file

`--answers <file>`: a JSON object keyed by pointers.

```json
{ "/source/type": "csv", "/pipeline": "jan", "/source/fields/Date/pattern": "dd/MM/yyyy", "/key/fields": ["Id"] }
```

- **Any answer at a pointer the engine's schema admits is accepted, asked or not.**
  This is how an agent adds an optional block, a second stream or a `fieldMap` entry
  the interview did not ask for. An answer the schema rejects comes back as a question
  at the same pointer, with the validation error as the message.
- An answer settles its property whatever the pre-fill proposed.
- A `secret` is accepted only as `${env.NAME}` (`^\$\{env\.[A-Za-z_][A-Za-z0-9_]*\}$`);
  a bare name is not wrapped. The check runs on the final recipe at every field the
  schema marks secret, whatever pointer the answer came in at (an object at
  `/source/auth` is checked too). Anything else — any other string, any non-string —
  may be the secret itself: it is removed, never written or echoed, and the question
  comes back with the message `<description> — write the name of the environment
  variable that holds it, as ${env.NAME}; the value itself is never written to the
  recipe.` A `secret` question never carries a default. While drafting, `${env.*}` resolves to a
  placeholder, so the variable need not be set.
- `null` at an optional property declines it: the property is left out and its
  question closes (`"/incremental/cursorField": null` drafts a REST source without
  `incremental`). Pre-fill questions for optional properties are `required: false`.
- The file must be a JSON object; anything else is a usage error (exit `2`), reported
  without quoting the file.

## The engine question

Without `--type`, the first response asks one question, `/source/type`, and nothing
else. Its options are the registered manifests with `label` (`displayName`),
`description`, `interface` (`file` | `api`) and, for a profile, `domain`,
so an agent answers in one step. With a sample file the options are the `file`
engines, and the generic engine for the detected format is the `default` at
confidence `0.9`: a sample settles the kind of source, never the engine, because a CSV
may belong to a plugin's file profile rather than to `csv`. The terminal splits this question into "what
kind of source", "is it for a specific function" and "which engine".

`--type <id>`, or an answer at `/source/type`, skips it.

## Arrays and `fieldMap`

- **Add another.** When the first item of an array of objects (`streams`, flr and pdf
  `columns`) is complete, a `boolean` question at `<array>/<n>` (the next index) asks
  whether to add another. `true` opens item `n`; `false` stops. Answer
  `"/source/streams/1": false` to stop after one stream.
- **`/source/fieldMap/-`.** For a manifest whose `fieldMap` lists required outputs
  (for example `amount` and a date), each listed output is asked as a `map` question at
  `/source/fieldMap/<output>`, then a `text` question at `/source/fieldMap/-` asks for
  another output name. An empty answer stops; a name opens a `map` question for it, and
  never overwrites an output already mapped. While none of a `fieldMap` `anyOf`
  alternative is mapped (for example one of several date outputs),
  `/source/fieldMap/-` is instead a required `choice` naming them.
  A column nobody maps stays unmapped.

## Validation and the trial

A draft with no open questions is rendered and validated exactly as `portara validate`
would. Each issue becomes a question at its `path`; an already answered pointer shows
the answer as the default. File sources are then tried against the sample (skip with
`--no-trial`), API sources only with `--trial`, capped at `--sample-rows` (default 200)
rows, rejected rows included. A reject that names a column reopens
`/source/fields/<column>` (a column of the sample) or `/source/fieldMap/<name>` (an
output, e.g. a profile's `amount`) once, when that pointer was never answered; the
question's default is the current value, so answering it back insists. A reopened
report is `needs-answers`, without `yaml`. A `required` issue of an `anyOf`
alternative comes back `required: false`, and an issue at a parent pointer is dropped
when its children have their own. An engine `ConfigError` during the trial is a
question at `/source` (`needs-answers`, answers kept). An API trial runs with the real
environment: an unset credential variable is an `env` error, exit `3`, before any call.

The command keeps no count of rounds between calls. An agent stops after five rounds
that make no progress and reads `validation.errors`. The terminal interview counts its
own rounds and reports `status: invalid`, exit `3`, after five; if its input ends first
it reports `needs-answers`, exit `0`.

## Exit codes

| Code | When                                                                                                                                                        |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | `complete`, or `needs-answers`                                                                                                                              |
| 1    | The trial failed with an engine error other than row rejects                                                                                                |
| 2    | The sample, the answers file or the sample response cannot be read; the answers file is not a JSON object; `--out` cannot be written; a bad `--sample-rows` |
| 3    | An unknown `--type`; an API `--trial` whose credential variable is unset; on the terminal, still invalid after five rounds                                  |
| 4    | `--trial` on an API source needs `portara auth`                                                                                                             |

## The agent loop

```
1. portara draft <sample> [--type id] --json           → questions
2. write answers.json { "<pointer>": value, … }
3. portara draft <sample> --answers answers.json --out p.yml --json
4. until "status": "complete" (or "invalid" after 5 rounds → read validation.errors)
5. portara validate p.yml --json; portara extract p.yml --out x.ndjson --json
```

For an API source, replace `<sample>` with `--type <id> --sample-response <saved.json>`.
`scripts/verify-m3.sh` runs this loop for a CSV, the field-map route and a REST API.
