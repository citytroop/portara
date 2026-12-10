# The Source Profile

What `portara introspect <pipeline.yml>` writes: a description of a configured source
that does not copy it. Fields, types, counts, masked shapes, candidate keys and
cursors; never a value.

- Path: `<workDir>/profiles/<sourceId>.json` (default work dir `.portara`), or `--out`.
- Schema: `@portara-io/core/schemas/source-profile.schema.json`
  (`$id` `https://portara.dev/schemas/v1/source-profile.schema.json`).
- `portara introspect --json` prints `{ ok, path, profile }`, plus `samplesPath` when a
  samples file was written.

The profile is built from the rows' `payload` (the record after any `fieldMap`), read
through the engine with no cursor until `--sample-rows` rows (default 200). An API
source reads through its own cache, rate limit and daily budget.

## Document

```jsonc
{
  "profileVersion": 1,
  "sourceId": "ledger", "type": "xlsx", "pipeline": "ledger-export",
  "generatedAt": "2026-10-06T10:00:00Z", "runId": "…", "sampleRows": 200,
  "streams": [{
    "name": "transactions", "cursorKind": "file-watermark", "supportsIncremental": true,
    "declaredSchema": { },                 // from discover(), when the engine declares one
    "rowsSampled": 45, "batchesRead": 1,
    "fields": [{
      "path": "amount",                    // dotted for nested objects, depth ≤ 3
      "types": { "string": 45 },           // JSON type → count
      "type": "string",                    // the dominant JSON type
      "textLooksLike": { "kind": "decimal", "share": 1 },   // date | date-time | decimal | integer | uuid, when ≥ 0.5
      "nulls": 0, "distinct": 44, "distinctCapped": false,
      "length": { "min": 4, "max": 8 },    // text only
      "shapes": [{ "shape": "-99.99", "count": 30 }, { "shape": "999.99", "count": 15 }],
      "candidateKey": false, "candidateCursor": false
    }],
    "otherKeys": 0,
    "candidateKeys": [["entryReference"]],
    "candidateCursors": ["transactionDate"],
    "declaredKeyFields": ["entryReference"], "declaredCursorField": "transactionDate"
  }]
}
```

## Rules

- **Shapes.** A letter of any script becomes `A`, a decimal digit `9`, whitespace `_`;
  any other character stays as it is. Truncated at 32 characters with `…`. The five
  most common shapes, with counts. A number is shaped from its canonical text; a
  boolean, object or array has no shape. A value made only of punctuation therefore
  appears as it is.
- **No values.** No minimum, maximum, first, last or example value. Lengths and counts
  only.
- **Distinct counts** are exact below 10 000. A field that reaches 10 000 distinct
  values stops counting there and is reported `distinct: 10000, distinctCapped: true`
  (capped means `≥ 10 000`: exactly 10 000 distinct values is reported as capped).
  A capped field is never a candidate key.
- **`textLooksLike`** is reported when at least half of the field's text values look
  like one kind; `share` is that fraction of the text values.
- **Candidate key** (needs at least 20 sampled rows): a field present in every row,
  never null, all distinct. A single field whose text is entirely decimal-looking or
  date/date-time-looking is not offered (a measure or a date is not a key); an integer
  stays eligible. When no single field qualifies, the first pair of top-level scalar
  fields (among the first 20) that is distinct across every row is offered.
- **Candidate cursor:** a field present and non-null in every row whose text looks like
  a date or date-time in every row, or whose values are all integers that never
  decrease in read order.
- **Map-like objects.** A key at any depth, the top level included, present in fewer
  than `max(2, ceil(0.1 × rows))` sampled rows is not listed; it is counted in
  `otherKeys` and its own children are dropped. A key seen in one row is therefore never
  listed, and a document whose top-level keys are themselves data (an object keyed by
  account number) lists no fields at all. A one-row sample lists none either.
- **Arrays** are counted under type `array` and not descended.
- `declaredKeyFields` and `declaredCursorField` repeat what the engine's `discover()`
  says; `declaredSchema` is copied from it when the engine declares one.

## The samples file

Opt-in with `--samples <n>` (default 0): `<workDir>/profiles/<sourceId>.samples.json`,
written at mode `0600` (also when the file already existed), never printed.

```jsonc
{ "profileVersion": 1, "sourceId": "ledger", "generatedAt": "…",
  "streams": { "<stream>": { "<path>": [ up to n distinct scalar values, in read order ] } } }
```

It holds raw values. It exists so that a person, or an agent working locally, can see
a few values while writing a `fieldMap` by hand. Nothing in it is sent to a model
(decision of 2026-10-02).
