# Run state machine

Source of truth: [`packages/core/src/run-state.ts`](../packages/core/src/run-state.ts) (`RUN_TRANSITIONS`, `canTransition`). The executor arrives with the optional binder (M6); M0 fixes the table. Without the binder, `extract`, `transform` and `load` run as separate commands chained by NDJSON files and no run state is kept.

```
pending → extracting → staged → normalizing → loading → reconciling → done
                                                                     ↘ done_with_exceptions
any non-terminal state → failed
failed → extracting | normalizing | loading      (resume at last committed batch when config_hash matches)
```

| From          | To                                      |
| ------------- | --------------------------------------- |
| pending       | extracting, failed                      |
| extracting    | staged, failed                          |
| staged        | normalizing, failed                     |
| normalizing   | loading, failed                         |
| loading       | reconciling, failed                     |
| reconciling   | done, done_with_exceptions, failed      |
| failed        | extracting, normalizing, loading        |
| done          | —                                       |
| done_with_exceptions | —                                |

Run kinds: `normal | sync | retry | dry_run`. A `sync` run is the same machine with incremental extraction from persisted cursors and a window-scoped reconcile; `retry` replays open exceptions through the transform chain; `dry_run` stops after the schema diff.

`done` requires a passing reconcile and zero open exceptions. `--from normalize` re-enters at `normalizing` from staging without re-extracting.
