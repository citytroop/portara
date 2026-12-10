# ADR-0005: Reading a SQL table is its own milestone, not part of M7

Date: 2026-11-07 · Status: accepted

## Context

The original design has always listed relational databases (MySQL, Postgres, MSSQL,
Oracle) among Portara's sources, and `examples/postgres-nightly-sync.yml` has shown a
`source: { type: postgres }` recipe since that design was first written. The
only *commitment* to build it, however, was one clause inside the M7 bullet — "SQL
sources via Kysely (keyset cursors)" — in a milestone that is otherwise about the
`llm-classify` step, the mapping drafter, the sidecar protocol and the `@portara-io/mcp`
server.

That bundling has no technical basis. A SQL source engine is an ordinary source engine
under the M0 contract: `discover()` lists tables, `read()` pages with a keyset cursor,
the key comes from the declared primary key. `keyset` is already one of the cursor
kinds in `specs/engine-contract.md`, and `@portara-io/connector-sql` already carries the
Kysely connection code and both dialects for the destination side. Leaving the clause
in M7 made a database read wait on the AI work for no reason, and the user asked for it
to stand on its own.

Renumbering was considered and rejected: M6, M7 and M8 are referenced in roughly 45
places, including two test assertions and the user-facing message
`llm-classify arrives with M7` in `packages/transform/src/compile.ts`.

## Decision

1. **A new milestone, M5.75 — source SQL engine**, holds the `postgres` and `mysql`
   **source** engines. It sits after M5.5 (an aggregator API profile, built for a private use) and before the
   optional M6 binder, and is numbered fractionally exactly as M2.5 and M5.5 were, so
   that M6, M7 and M8 keep their numbers and every existing reference to them stays
   correct.
2. **M7 is purely LLM and MCP.** The SQL-sources clause is removed from it.
3. **The source side lives in `@portara-io/connector-sql`**, the package that already
   holds the destinations, because it shares the connection code and the dialects. It
   remains a `core`-only dependency and must not import any other engine (ADR-0001,
   ADR-0003).
4. **Read-only by construction**: no DDL, no writes, one read transaction per stream
   with a statement timeout. The destination side of the same package is the only part
   that writes.
5. **Keyset cursors**, on a declared `cursorField` or the primary key, with the key
   computed at extraction from the primary key (`naturalKey`) or a content hash when
   the table has none. The usual rules apply unchanged: keys at extraction, a cursor on
   every batch, resume re-reads an overlap.

## Consequences

- `examples/postgres-nightly-sync.yml` stops being aspirational once M5.75 ships; until
  then it carries a note saying so. (Done: M5.75 shipped on 2026-11-09 and the example
  runs; `scripts/verify-m5.75.sh` proves it.)
- `portara validate` must stop passing a recipe whose `source.type` no build registers.
  When this was decided it printed a warning and exited `0`, which is why that example
  looked healthy for weeks; it now fails with exit `3`, for an unregistered
  `source.type` and `target.type` alike. This was in scope for M5.75 because the
  milestone is what exposed it.
- Database-to-database work (the `crm-sync` example) becomes possible with no binder:
  `extract` from Postgres, `transform`, `load` into Postgres, chained by a script, the
  same shape as the daily sync scripts of the first profiles.
- MSSQL and Oracle sources stay out of scope, as their destinations do.
- M6 remains optional and unblocked; nothing in M5.75 depends on it.
