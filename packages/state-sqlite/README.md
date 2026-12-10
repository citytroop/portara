# @portara-io/state-sqlite

The Portara local state store.

This package is the local state store of Portara: a SQLite file at `.portara/state.db`, opened with better-sqlite3. Today it is a skeleton. The full schema arrives with the optional run state machine, which will record runs, cursors and row-level exceptions there.

This package is part of [Portara](https://github.com/citytroop/portara#readme). Start with the repository README for the overview and the guides.

## Install

```bash
npm install @portara-io/state-sqlite
```

The package is not published yet.

Needs Node 22.12 or later.

## Licence

[Apache-2.0](LICENSE). Copyright 2026 Dimitris Magdalinos.
