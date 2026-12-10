# Contributing to Portara

Thank you for taking the time to help. This page tells you how to set up the
project, what to run before you open a pull request, and the few rules that
matter.

## Set up

You need:

- **Node** at the version in [`.nvmrc`](.nvmrc) (22.22.2; anything from 22.12 up works). With nvm, run `nvm use`.
- **pnpm 10**. `corepack enable` gives you the version pinned in `package.json`.

Then:

```bash
pnpm install
pnpm build
```

Build before you test. Packages import each other's built output, and
`pnpm build` builds them in the right order.

The repository map and the engine contract are in [AGENTS.md](AGENTS.md). Read
it before you change an engine.

## Checks to run before a pull request

These are the checks CI runs. Run them all:

```bash
pnpm build && pnpm typecheck && pnpm lint && pnpm format:check && pnpm test
CI=true pnpm test   # what CI runs; a test must not read the ambient CI
```

If you touched an engine or the command line, also try the part you changed:

```bash
node apps/cli/dist/bin.js connectors list --json     # your manifest appears (add --plugin <package> for a plugin)
node apps/cli/dist/bin.js plugins list --check       # a plugin package: found by its marker, loads, lists its engines
node apps/cli/dist/bin.js detect <sample-file>       # file engines: a proposed source block, no sample values
node apps/cli/dist/bin.js draft <sample> --type <name> --json   # your engine's questions
node apps/cli/dist/bin.js transform --help
node apps/cli/dist/bin.js load --help
```

The end-to-end scripts prove whole paths. Run the ones that cover your change:

```bash
bash scripts/verify-m5.sh        # extract -> transform -> load (Docker postgres:16, or PORTARA_VERIFY_PG_URL)
bash scripts/verify-m5.75.sh     # the postgres source end to end (same postgres options)
bash scripts/verify-m7a.sh       # the llm-classify step with recorded answers; no key or network needed
bash scripts/verify-plugins.sh   # plugin loading through the test plugin
```

If you changed a `package.json` or what a package ships, run `pnpm pack:check`.
It checks that each package's tarball holds what it should and nothing else.

## House rules

- **Tests use recorded fixtures and no network.** At most one live test per
- **Placeholders, not real names.** Tests, fixtures, examples and documents name no real company or service. Use reserved hosts such as `api.example.com`, made-up ids, and the placeholders `<plugin-package>` and `<plugin-type>`.
  engine, switched on by an environment variable and skipped otherwise.
- **No secrets or personal data in fixtures.** Use made-up values.
- **`--json` output is an API.** Add fields. Never rename or remove one.
- **Engines depend on `@portara-io/core` only** (and `@portara-io/testkit` for
  tests). Engines never import each other. The exceptions are listed in
  AGENTS.md.
- **Document every option in the manifest.** Each user-facing option goes in
  the engine's `configSchema` with a `description`, and the manifest carries at
  least one complete example. The manifest drives `portara validate`,
  `portara draft` and the generated docs.
- **Fail closed.** A bad row becomes a failed row or a non-zero exit. It is
  never skipped silently.
- **Apache-2.0 only.** Do not copy code from projects under the Elastic
  License (ELv2), the Sustainable Use License (SUL), the Business Source
  License (BSL) or the Functional Source License (FSL). A new dependency must
  have a permissive licence; see
  [docs/third-party-licences.md](docs/third-party-licences.md).
- **Keep the guide current.** If you change what a user sees, update
  [docs/guides/overview-and-how-to.md](docs/guides/overview-and-how-to.md).

Code style is enforced by ESLint and Prettier. `pnpm lint:fix` and
`pnpm format` fix most things.

## Proposing a change

- **A fix** (a bug, a typo, a wrong doc): open a pull request directly.
- **Anything larger** (a new option, a new command, a change to the contract):
  open an issue first. Say what you need and why. This saves you from writing
  code that does not fit the design.

Keep a pull request to one subject. Add tests for what you change.

## New connectors

A new connector is normally published as its own plugin package, not added to
this repository. A pipeline names the package under `plugins:` and the command
line loads it like a built-in one. You keep control of your connector and its
release schedule.

[docs/guides/building-a-connector.md](docs/guides/building-a-connector.md)
shows how to build one. Open an issue if you think a connector belongs in the
core set.

## Security

Do not report a vulnerability in a public issue. See [SECURITY.md](SECURITY.md).

## Licence of contributions

Portara is licensed under the [Apache License 2.0](LICENSE). By submitting a
contribution you agree that it is licensed under the same terms, as section 5
of the licence describes. What comes in is under the same licence as what goes
out. There is no separate contributor agreement to sign.
