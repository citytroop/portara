# @portara-io/connector-rest

The Portara source engine for REST APIs.

This package is the generic REST source engine of Portara. It reads any JSON REST API described in YAML, with strategies for authentication and pagination, a rate limiter, a disk cache of raw responses, and a cursor on every batch so that a run can resume.

A more specific connector can be written as a profile on top of this engine instead of from scratch.

This package is part of [Portara](https://github.com/citytroop/portara#readme). Start with the repository README for the overview and the guides.

## Install

```bash
npm install @portara-io/connector-rest
```

The package is not published yet.

Needs Node 22.12 or later.

## Licence

[Apache-2.0](LICENSE). Copyright 2026 Dimitris Magdalinos.
