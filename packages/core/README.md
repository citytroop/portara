# @portara-io/core

The Portara engine contract.

This package is the contract every Portara engine is written against: the types (row envelopes, cursors, connector manifests), the JSON Schemas, the idempotency keys, the NDJSON writer and reader, and the pipeline loader. It has no native dependencies.

The JSON Schemas ship in `schemas/` and can be imported as `@portara-io/core/schemas/<name>.schema.json`. Engines and plugins depend on this package and on nothing else in Portara.

This package is part of [Portara](https://github.com/citytroop/portara#readme). Start with the repository README for the overview and the guides.

## Install

```bash
npm install @portara-io/core
```

The package is not published yet.

Needs Node 22.12 or later.

## Licence

[Apache-2.0](LICENSE). Copyright 2026 Dimitris Magdalinos.
