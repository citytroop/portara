# @portara-io/load

The Portara load engine.

This package is the load engine of Portara, behind `portara load`. It records a clean NDJSON stream in a database table or a file. It works in two passes: it plans the schema from the rows, then writes them. A batch the target refuses is split until the bad rows are found; those go to a failed file and the rest are written.

It does not care where the rows came from, and it works with any destination that implements the contract in `@portara-io/core`.

This package is part of [Portara](https://github.com/citytroop/portara#readme). Start with the repository README for the overview and the guides.

## Install

```bash
npm install @portara-io/load
```

The package is not published yet.

Needs Node 22.12 or later.

## Licence

[Apache-2.0](LICENSE). Copyright 2026 Dimitris Magdalinos.
