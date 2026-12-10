# ADR-0004: Transform and load are standalone engines; the binder is optional

Date: 2026-10-06 · Status: accepted

## Context

The original design's M4 bundled the run state machine, the exceptions table, the transform DSL, the destinations and sync mode into one phase. Transforms alone are a large deliverable (Tier-1 DSL, lookups, filters, rules, Tier-2 scripts, poison-row handling). The autonomous-engines model (ADR-0001) already lets an external orchestrator chain engines through NDJSON files, which made it odd that loading a database — the step that records the final output — required the binder. The user also observed that the roadmap had no phase whose job was simply to take the previous phases' output and record it in a medium (database or file).

## Decision

1. **`portara transform`** (M4, `@portara-io/transform`) is a standalone engine: NDJSON RowEnvelopes in, NDJSON out (`--out` for rows that passed, `--failed` for rows that did not, each with step id and `errorClass`). `meta` and `idempotencyKey` pass through untouched; a transform never re-keys. The source-side `fieldMap` (M2.5) stays in the file engine: it runs before the key, `transform` runs after it.
2. **`portara load`** (M5, destinations in `connector-sql`, `connector-mongodb` and file destinations in `connector-files`) is a standalone engine: NDJSON in, the final output recorded in the medium named by `target:` — a database table or a file — with `append | merge | replace`, where `merge` is a true upsert on the idempotency key. Rejected rows go to a `--failed` stream; a load report is printed with `--json`.
3. **The binder is optional** (M6). It runs extract → transform → load in-process through the same engine interfaces and adds durable state: resume, the exceptions table with retry and write-off, reconcile, `mode: sync`, the scheduler. No binder feature may become a prerequisite for the three-command chain.
4. LLM/MCP moves to M7 and docs/release to M8. *(Amended 2026-11-07 by ADR-0005: the SQL-sources clause that M7 also carried is pulled out into its own milestone, M5.75. M7 keeps its number and is now purely LLM/MCP.)*

## Consequences

- The NDJSON format is a hand-off between engines, not only a debug sink: `transform` and `load` are readers of it, and the `end` record's cursor is how a binder-free orchestrator does incremental runs (`extract --cursor`).
- The first end-to-end proof of the first use case is a shell script chaining the three commands into Postgres (M5), before any state machine exists.
- `DestinationConnector` implementations live with the load engine; the binder reuses them.
- The guide must teach the rule "before the key: `fieldMap`; after the key: `transform`".
- The `onConflict` option already accepted by the file engines' config is honoured by the load engine (M5), not the binder.
