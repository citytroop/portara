# @portara-io/connector-sql

The Portara PostgreSQL and MySQL engines.

This package holds the `postgres` and `mysql` engines of Portara, built on Kysely. As destinations they create and widen the table for you, show the planned changes with `--dry-run`, and write with true upserts. As sources they read a table or a query on a read-only snapshot, page with keyset cursors, and key each row by its primary key or a content hash.

This package is part of [Portara](https://github.com/citytroop/portara#readme). Start with the repository README for the overview and the guides.

## Install

```bash
npm install @portara-io/connector-sql
```

The package is not published yet.

Needs Node 22.12 or later.

## Licence

[Apache-2.0](LICENSE). Copyright 2026 Dimitris Magdalinos.
