# ADR-0001: Portara is a collection of autonomous engines

Date: 2026-09-23 · Status: accepted · Amended by [ADR-0004](0004-standalone-transform-and-load.md) (2026-10-06): transform and load are standalone engines and the binder is optional

## Context

The first use case (account statements read through an aggregator API, for a private use) needs the riskiest work — auth, consent, rate limits — retired first, and the user wants to test against real accounts as early as possible. A horizontal plan (all connectors, then state, then CLI) would delay that by months.

## Decision

Deliver vertical slices: a **contract** (`@portara-io/core`, fixed in M0), then one engine at a time — API engine (M1), file engine (M2), config-build engine (M3) — each a standalone CLI command that reads YAML and emits NDJSON, then the **binder** that connects them through the run state machine (originally M4; re-cut by ADR-0004 into M4 transform, M5 load, M6 optional binder). External orchestrators (cron, Kestra, n8n calling the CLI) can bind engines without the built-in state machine.

Rules: an engine depends only on `core` at runtime; no engine imports another; idempotency keys are computed at extraction; every batch emits a cursor; every command supports `--json` and stable exit codes; n8n is never embedded (Sustainable Use License).

## Consequences

- The contract must be right before any engine exists → `@portara-io/testkit` ships a contract suite and a fixture engine that passes it (M0).
- Output-shape drift between engines is caught by the shared suite, not by integration tests later.
- Some M0 pieces (transform/destination interfaces, run-state table) are types/data only until the transform (M4), load (M5) and binder (M6) milestones.
