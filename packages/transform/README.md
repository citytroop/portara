# @portara-io/transform

The Portara transform engine.

This package is the transform engine of Portara, behind `portara transform`. It applies the steps a pipeline declares (map, filter, derive, lookup, rules), script steps, and the `llm-classify` step to extracted rows. NDJSON goes in; a clean file and a failed file come out.

A bad row never stops a batch: it goes to the failed file with an error class. The transform never changes a row's idempotency key.

This package is part of [Portara](https://github.com/citytroop/portara#readme). Start with the repository README for the overview and the guides.

## Install

```bash
npm install @portara-io/transform
```

The package is not published yet.

Needs Node 22.12 or later.

## Licence

[Apache-2.0](LICENSE). Copyright 2026 Dimitris Magdalinos.
