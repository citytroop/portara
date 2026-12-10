# Example transform scripts

Complete, runnable `script` steps for the `transforms:` block. The first four are one
per use case in ["Scripting a transform step"](../../docs/guides/overview-and-how-to.md#715-scripting-a-transform-step)
in the guide; the last is the step `examples/csv-to-postgres.yml` names.

| File | Use case |
| --- | --- |
| [`match-customer.mjs`](match-customer.mjs) | Check a record against a row of another table, and fill fields from it |
| [`drop-repeats.mjs`](drop-repeats.mjs) | Drop a record the batch already holds |
| [`parse-shipping-details.mjs`](parse-shipping-details.mjs) | Take apart a packed text field the field map cannot express |
| [`check-running-total.mjs`](check-running-total.mjs) | Compare each record with its neighbours in the batch |
| [`normalize-phone.mjs`](normalize-phone.mjs) | Put a free-text column into one agreed shape before it is loaded |

Each one exports `apply(rows, ctx)` and returns `{ ok, failed }`, keeps every `meta`
untouched, and reads nothing that changes between runs. Copy the file next to your
recipe, as `./steps/<name>.mjs`, and name it in a `script` step.
