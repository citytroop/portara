# specs/

The agent contract. Versioned with the same discipline as the CLI: additive changes only within a major.

| Document                                                     | What it fixes                                                                                        |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| [engine-contract.md](engine-contract.md)                     | Row envelopes, streams, batches, cursors, idempotency keys, manifests, engine module shape, the transform engine's rules, the destination contract (`DestinationConnector`, write dispositions, finish protocol) |
| [ndjson-format.md](ndjson-format.md)                         | The NDJSON debug sink / staging record format, and the failed stream written by `portara transform` and `portara load` |
| [staging-format.md](staging-format.md)                       | The `.portara/` directory layout                                                                     |
| [run-state-machine.md](run-state-machine.md)                 | Run states, kinds and the transition table                                                           |
| [draft-protocol.md](draft-protocol.md) | How a program drives `portara draft`: questions out, answers in, exit codes |
| [source-profile.md](source-profile.md) | The value-free Source Profile written by `portara introspect`, and the opt-in samples file |
| [adr/](adr/)                                                 | Architecture decision records                                                                        |

## JSON Schemas

Machine-readable schemas live in [`packages/core/schemas/`](../packages/core/schemas/) so they ship with `@portara-io/core` (importable as `@portara-io/core/schemas/<name>.schema.json`, or via `schemas` from the package):

| `$id`                                                          | File                             |
| -------------------------------------------------------------- | -------------------------------- |
| `https://portara.dev/schemas/v1/pipeline.schema.json`          | `pipeline.schema.json`           |
| `https://portara.dev/schemas/v1/connector-manifest.schema.json`| `connector-manifest.schema.json` |
| `https://portara.dev/schemas/v1/row-envelope.schema.json`      | `row-envelope.schema.json`       |
| `https://portara.dev/schemas/v1/ndjson-record.schema.json`     | `ndjson-record.schema.json`      |
| `https://portara.dev/schemas/v1/cursor.schema.json`            | `cursor.schema.json`             |
| `https://portara.dev/schemas/v1/source-profile.schema.json` | `source-profile.schema.json` |

`specs/connectors.json` is generated, not hand-written: `pnpm connectors:registry` runs `portara connectors list --json`, writes it and formats it with Prettier, so it always matches the registered manifests and passes `pnpm format:check`; a CLI test asserts the committed file equals the live output.

The `failed` NDJSON stream is written by `portara transform` (M4) and `portara load` (M5, [ndjson-format.md](ndjson-format.md)); the load report is the `--json` output of `portara load` (see [engine-contract.md](engine-contract.md) and [ADR-0004](adr/0004-standalone-transform-and-load.md)).
