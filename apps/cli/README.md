# @portara-io/cli

The `portara` command line.

This package is the command line of Portara, a data migration and sync engine. It reads a pipeline written in YAML and runs one job at a time: `extract` reads a source, `transform` cleans the rows, `load` records them in a database or a file. Other commands validate a pipeline, draft one from a sample, and list the connectors.

Every command supports `--json` and uses fixed exit codes, so a script or an agent can drive it. Connectors that are not built in are loaded from plugin packages that a pipeline names under `plugins:`.

This package is part of [Portara](https://github.com/citytroop/portara#readme). Start with the repository README for the overview and the guides.

## Install and run

```bash
npm install @portara-io/cli
npx @portara-io/cli --help
```

The package is not published yet. The binary is called `portara`; once the package is published, run it with `npx @portara-io/cli`. Use the scoped name: the unscoped npm name `portara` belongs to an unrelated package. Needs Node 22.12 or later.

## Licence

[Apache-2.0](LICENSE). Copyright 2026 Dimitris Magdalinos.
