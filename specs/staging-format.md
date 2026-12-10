# `.portara/` layout

Project-local, like `.git/`. Created on first use, git-ignored.

```
.portara/
├── state.db                 durable, small: runs, cursors, load_packages, batches, row_exceptions, llm_cache (optional binder, M6)
│                            M0: `meta` table with schema_version + created_at; WAL journaling
├── staging/<runId>/<streamId>.ndjson   per-run bronze (raw rows) in portara-ndjson format
├── cache/<sourceId>/<requestKey>.json   one raw HTTP response per request (M1 raw-response cache)
├── cache/<sourceId>/budget.json         per-bucket daily call count, resets at UTC midnight (M1 rate limiter)
├── auth/<sourceId>.json     consent/credential session, mode 0600: { strategy, createdAt, validUntil, data } (M1)
├── rejects/<runId>/<streamId>.ndjson   rows an engine could not carry (file parse failures M2; SQL NULL-cursor rows M5.75), raw source rows so dir 0700 / file 0600
├── profiles/<sourceId>.json          Source Profile from `portara introspect`: structure and masked shapes, no values (M3, specs/source-profile.md)
└── profiles/<sourceId>.samples.json  opt-in (`--samples n`), mode 0600, raw values: up to n distinct values per field; never printed (M3)
```

Staging in M0–M5 is the NDJSON file format above: engines are testable and drivable with no database, and `extract → transform → load` chain through NDJSON files. The optional binder (M6) adds `staging/<runId>.db` (SQLite ATTACHed to state.db) so a batch's rows, batch row and cursor commit in one transaction; the NDJSON form remains the swap-in behind the `StateStore` interface and the `--out` path for external orchestrators.

Retention: migration runs keep staging until `done`; sync mode prunes with `staging: { retain: 30d }`.
