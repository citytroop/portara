// Use case: drop a record the batch already holds.
//
// Keeps the first record of each receipt number and leaves the rest out of both
// output files. A record left out of `ok` and `failed` is dropped: counted in
// the report, written nowhere, not an error.
//
// Scope: a script sees one batch at a time, so this removes repeats inside a
// batch, not across batches or runs. The defence against those is the receipt
// number itself with `write: { mode: merge }` in the target, which overwrites
// the earlier copy instead of adding a second one.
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
