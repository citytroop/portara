# Third-party licences

An audit of the licences of the packages Portara depends on when it runs.
It states findings. It is not legal advice.

- **Date:** 2026-12-10
- **Branch:** `feat/public-documents`, against the committed `pnpm-lock.yaml`
- **Scope:** production dependencies only (`dependencies` and their own dependencies). Tools used only to build and test (`devDependencies`) are not shipped and are not covered.

## Verdict

**Nothing is flagged.** Every one of the 65 third-party packages that the publishable Portara packages depend on in production is under a permissive licence: MIT, ISC, BSD-3-Clause, Apache-2.0 or the Unlicense. The same holds for all 162 production packages of the whole workspace.

| Category              | Licences looked for                                             | Found |
| --------------------- | --------------------------------------------------------------- | ----- |
| Copyleft              | GPL, LGPL, AGPL, MPL, EPL                                       | none  |
| Source-available      | ELv2, SUL, BSL, FSL, SSPL                                       | none  |
| Unknown or unlicensed | no `license` field, `UNLICENSED`, `SEE LICENSE IN`, custom text | none  |

All the licences found are commonly accepted as compatible with distributing a project under Apache-2.0. They ask for the copyright notice and the licence text to be kept with copies of the code. Portara does not copy this code into its own packages (see "What Portara ships" below), so each dependency arrives from npm with its own licence file.

## How this was produced

```bash
pnpm licenses list --prod --json
```

That command reports the whole workspace, private packages included. To narrow it to what a user of the published packages installs, the dependency tree of each publishable package was also read with:

```bash
pnpm --filter <package> ls --prod --depth Infinity --json
```

and the `license` field of every package in that tree was read from its own `package.json` in `node_modules`. The two sources agree for every package: no mismatch.

The publishable packages are the eleven without `"private": true`: `@portara-io/cli`, `config-build`, `connector-files`, `connector-rest`, `connector-sql`, `core`, `llm`, `load`, `state-sqlite`, `testkit` and `transform`.

## Licence types

Counts are distinct package versions.

| Licence       | Packages publishable packages depend on | Packages in the whole workspace |
| ------------- | --------------------------------------: | ------------------------------: |
| MIT           |                                      54 |                             125 |
| Apache-2.0    |                                       3 |                              16 |
| ISC           |                                       4 |                               9 |
| BSD-2-Clause  |                                       0 |                               6 |
| BSD-3-Clause  |                                       3 |                               4 |
| Unlicense     |                                       1 |                               1 |
| BlueOak-1.0.0 |                                       0 |                               1 |
| **Total**     |                                  **65** |                         **162** |

The workspace column is larger because it includes the production dependencies of private packages that are never published (mostly the shared lint configuration). BSD-2-Clause and BlueOak-1.0.0 appear only there. Both are permissive.

## Direct production dependencies

Dependencies on other `@portara-io/*` packages are left out: they are Apache-2.0, like the rest of this repository.

### @portara-io/cli

| Dependency | Version | Licence |
| ---------- | ------- | ------- |
| commander  | 15.0.0  | MIT     |
| yaml       | 2.9.1   | ISC     |

### @portara-io/config-build

No third-party production dependency. It depends on other Portara packages only.

### @portara-io/connector-files

| Dependency    | Version | Licence      |
| ------------- | ------- | ------------ |
| chardet       | 2.2.0   | MIT          |
| csv-parse     | 7.0.3   | MIT          |
| csv-stringify | 6.9.0   | MIT          |
| saxes         | 6.0.0   | ISC          |
| stream-chain  | 4.2.6   | BSD-3-Clause |
| stream-json   | 3.7.0   | BSD-3-Clause |
| tinyglobby    | 0.2.17  | MIT          |
| unpdf         | 1.8.1   | MIT          |
| yauzl         | 3.4.0   | MIT          |

### @portara-io/connector-rest

| Dependency    | Version | Licence |
| ------------- | ------- | ------- |
| jsonpath-plus | 10.4.0  | MIT     |

### @portara-io/connector-sql

| Dependency | Version | Licence |
| ---------- | ------- | ------- |
| kysely     | 0.29.6  | MIT     |
| mysql2     | 3.24.5  | MIT     |
| pg         | 8.23.1  | MIT     |

### @portara-io/core

| Dependency  | Version | Licence |
| ----------- | ------- | ------- |
| ajv         | 8.20.0  | MIT     |
| ajv-formats | 3.0.1   | MIT     |
| ulid        | 3.0.2   | MIT     |
| yaml        | 2.9.1   | ISC     |

### @portara-io/llm

| Dependency        | Version | Licence    |
| ----------------- | ------- | ---------- |
| @anthropic-ai/sdk | 1.14.0  | Apache-2.0 |
| yaml              | 2.9.1   | ISC        |

### @portara-io/load

No third-party production dependency. It depends on other Portara packages only.

### @portara-io/state-sqlite

| Dependency     | Version | Licence |
| -------------- | ------- | ------- |
| better-sqlite3 | 13.0.3  | MIT     |

### @portara-io/testkit

| Dependency | Version | Licence |
| ---------- | ------- | ------- |
| fflate     | 0.8.3   | MIT     |

### @portara-io/transform

| Dependency | Version | Licence |
| ---------- | ------- | ------- |
| csv-parse  | 7.0.3   | MIT     |
| jexl       | 2.3.0   | MIT     |
| yaml       | 2.9.1   | ISC     |

## Dependencies that are not MIT

54 of the 65 packages are MIT. The others, direct or indirect, are:

| Package            | Version | Licence      | Brought in by                  |
| ------------------ | ------- | ------------ | ------------------------------ |
| pg-int8            | 1.0.1   | ISC          | pg                             |
| saxes              | 6.0.0   | ISC          | direct dependency              |
| split2             | 4.2.0   | ISC          | pg                             |
| yaml               | 2.9.1   | ISC          | direct dependency              |
| fast-uri           | 3.1.8   | BSD-3-Clause | ajv, ajv-formats               |
| stream-chain       | 4.2.6   | BSD-3-Clause | direct dependency, stream-json |
| stream-json        | 3.7.0   | BSD-3-Clause | direct dependency              |
| @anthropic-ai/sdk  | 1.14.0  | Apache-2.0   | direct dependency              |
| @opentelemetry/api | 1.10.0  | Apache-2.0   | @anthropic-ai/sdk              |
| long               | 5.3.2   | Apache-2.0   | mysql2                         |
| fast-sha256        | 1.3.0   | Unlicense    | @anthropic-ai/sdk              |

All of these are permissive.

## Points checked by hand

Nothing below changes the verdict. These are the cases where the `license` field alone does not tell the whole story, so the package's own files were read.

- **`fast-sha256` (Unlicense).** A public-domain dedication. Its `LICENSE` file holds the Unlicense text. It comes in through `@anthropic-ai/sdk` (by way of `standardwebhooks`).
- **`@anthropic-ai/sdk` (Apache-2.0).** The package ships `LICENSE` (Apache-2.0) and `LICENSE-MIT`. The second file says the project moved from MIT to Apache-2.0 at version 1.0.0 and that MIT still applies to earlier versions and earlier contributions. The installed version is 1.14.0. It ships no `NOTICE` file.
- **`@opentelemetry/api` and `long` (Apache-2.0).** Each ships a `LICENSE` file and no `NOTICE` file.
- **`saxes` (ISC).** Its `package.json` says ISC, but the installed package holds no licence file. The licence is taken from the `license` field.
- **`unpdf` (MIT) contains PDF.js.** Its README says it ships a build of Mozilla's PDF.js inside the package (`dist/pdfjs.mjs`). PDF.js is Apache-2.0, which is permissive. The bundled file carries no licence header of its own; that is a matter for the `unpdf` package, not for Portara, which depends on it and does not copy it.
- **`better-sqlite3` (MIT) contains SQLite.** The package holds the SQLite source under `deps/` and compiled binaries. SQLite is in the public domain.

## What Portara ships

The built files in each package's `dist/` import their dependencies by name. No third-party code is copied into them, so the published tarballs hold Portara's own code only (plus the JSON Schemas in `@portara-io/core`). Each tarball carries the Apache-2.0 `LICENSE` and the `NOTICE` file; `pnpm pack:check` verifies that.

## Keeping this current

Re-run the command above when a dependency is added or upgraded, and update this page. A new dependency under a copyleft or source-available licence, or with no licence, should not be merged without a decision by the maintainer.
