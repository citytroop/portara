# portara-ndjson (format version 1)

The debug sink and file-staging format. One JSON object per line, `\n`-terminated, UTF-8, keys in canonical (sorted) order. Schema: `ndjson-record.schema.json`.

```
{"type":"header","format":"portara-ndjson","formatVersion":1,"runId":"…","sourceId":"…","stream":{StreamDescriptor},"startedAt":"…"}
{"type":"row","row":{RowEnvelope}}                        ← 0..n per batch
{"type":"failed","failure":{RowFailure}}                  ← 0..n per batch (failed streams)
{"type":"batch","batchId":"…","seq":0,"streamId":"…","rowCount":n,"failed":f,"cursor":{Cursor}}   ← failed only when f > 0
…
{"type":"end","rows":N,"batches":M,"failed":F,"cursor":{Cursor},"finishedAt":"…"}   ← failed only when F > 0
```

Rules

- Exactly one `header` first, one `end` last. Rows of a batch precede that batch's `batch` line, so the `batch` line is the durable checkpoint: a reader that sees it has every row of the batch.
- A *failed stream* (written by `transform` and `load`; `load` also reads the clean stream `transform` wrote, and its own failed rows carry `stepId: "load"`) is this same format with `failed` records in place of (or alongside) `row` records; `batch.failed`/`end.failed` count them. A transform's header/batch/end carry the *input's* identity, timestamps and cursors, so transforming the same input twice is byte-identical. The clean stream carries `row` records only; the failed stream carries `failed` records only (its `batch.rowCount` is `0`).
- Each line is written with a single write call, so a crash leaves at most one partial trailing line. Readers yield every complete line, then raise `NdjsonTruncatedError` (or report `truncated: true` with `collectNdjson(path, { tolerateTruncation: true })`). A file without `end` was interrupted; a `transform` that aborts on `maxRowErrors` deliberately writes no `end` to either file.
- The `end.cursor` is the last batch's cursor (or `none` when no batches were emitted) — what a caller persists to resume.
- `collectNdjson` separates checkpointed rows (`rows`, followed by their `batch` line) from `pending` rows of an interrupted batch, and reports `complete` (an `end` record was seen). Consumers replaying staging must use `rows`, never `pending`.

API (`@portara-io/core`): `NdjsonSink.open(path)` / `NdjsonSink.toWriter(fn)`, `.header()`, `.batch()`, `.row()/.failure()/.checkpoint()`, `.end({ finishedAt? })`; `writeSourceToNdjson(engine, stream, ctx, path, { cursor?, onBatch? })`; `readNdjson(path)`, `readNdjsonLines(source, label)`; `collectNdjson(path)` (also `failures`/`pendingFailures`); `validateNdjsonRecord(rec)`.

CLI: every `extract` command (M1+) accepts `--out <file.ndjson>`; `-` means stdout, so engines can be piped by an external orchestrator.
