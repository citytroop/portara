# ADR-0002: npm scope

Date: 2026-09-23 · Status: **accepted 2026-12-10: the scope is `@portara-io`**

## Finding (M0 scope check)

- `npm org ls portara` → `{ "portara": "owner" }`: the npm organisation **`portara` already exists** and is owned by another account (the same publisher as the unrelated unscoped package `portara@1.0.8`, "Apollo GraphQL rate limiter", last published 2022). `@portara/core` and `@portara/cli` return 404 only because nobody has published under that org yet; we cannot publish there.
- The unscoped name `portara` is taken, so `npx portara` will resolve to that package. The binary name `portara` inside our own scoped package is unaffected.
- Free at check time: `portara-dev`, `portarajs`, `portara-io`, `portara-engine` (all "Scope not found").

## Options

1. `@portara-dev/*` — closest to the project name; the `-dev` suffix is common for OSS tooling.
2. `@portarajs/*` — signals the TypeScript lane explicitly.
3. Ask the current `portara` org owner to transfer or invite (low odds, worth one email).

## Decision

The packages are published under **`@portara-io/*`**. The
check was repeated on the day: the npm user `portara` still holds the `@portara` scope and
the unscoped name, and `portara-io` was still unclaimed. Every workspace package was
renamed in one change. The project name, the `portara` binary, the `.portara/` work
folder, the `portaraPlugin` export and the `"portara": { "plugin": 1 }` marker are
unchanged.

The scope is not reserved until the npm organisation `portara-io` is created. Create it
before the first publish. `npx @portara-io/cli …` is the documented entry point, because
`npx portara` resolves to the unrelated package.
