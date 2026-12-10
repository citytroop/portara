# ADR-0007: The CLI loads connectors from packages a pipeline names under `plugins:`

Date: 2026-12-10 · Status: accepted

## Context

Until now the only way to add a connector to the `portara` CLI was to import it in
`apps/cli/src/registry.ts` and rebuild the tool. The engines are about to be
published, and anyone with a private connector, the project's own first profiles
included, would have had to fork the tool to run it. The public tool should ship
with the generic engines only, and an outside developer should be able to write a connector
as an ordinary npm package.

Where the list of packages to load lives decided the shape of the work. Three places
were considered:

1. **In each pipeline file**, as a `plugins:` key, plus a `--plugin` flag for the
   commands that run without a pipeline (`connectors list`, `draft`). A pipeline file
   is self-describing. The cost: the same line repeats across pipelines, and the flag
   is easy to forget.
2. **In a project file** (`portara.config.yml`) found by walking up from the current
   folder. One place to declare, no schema change. But a pipeline file stops being
   self-describing and behaves differently depending on where it is run.
3. **Both**, the project file as a default and the pipeline key as an addition. Most
   flexible, but it doubles the loader's edge cases and test matrix for a benefit few
   would use on day one.

## Decision

1. **Option 1.** A pipeline names its plugins under `plugins:` (npm package names, or
   `./` / `../` folders relative to the pipeline file); `connectors list` and `draft`
   take a repeatable `--plugin <name>`. The user chose this because the
   first public audience installs a connector and runs one pipeline, and for them the
   pipeline file should be the whole story. Option 3 can be added later without
   breaking Option 1; Option 2 is rejected for now.
2. **A plugin is a package with one named export**, `portaraPlugin: PortaraPlugin`
   (`apiVersion`, `name`, `version`, `sources`, `destinations`), whose engines are the
   same modules a built-in exports. `@portara-io/core` is a peer dependency of a plugin.
   Errors the tool must recognise across the boundary carry a stable `code`
   (`destination-config`, `destination-write`) instead of relying on `instanceof`.
3. **No override.** An engine id already registered for the same kind, by a built-in
   or by an earlier plugin, is an error. A plugin never replaces an engine, so there
   is never a question of which `csv` is running. A source and a destination may
   share an id, as the built-ins do.
4. **No auto-load.** A command loads only what its pipeline or its flags name.
   Installed plugins can be listed (`portara plugins list`, which reads the
   `"portara": { "plugin": 1 }` marker in `package.json` without running code) and
   checked (`--check`), and `connectors list` and `draft` can opt in to all of them
   with `--all-plugins`; nothing enters a run without being named.
5. **Fail before work.** Every problem with every listed plugin is collected and
   reported as a validation issue at `/plugins/<index>`, exit `3`, before any network
   or database access.
6. **`transform` and `detect` do not load plugins.** The transform resolves no engine
   and may run where the source's plugin is not installed; `detect` is closed over the
   file formats of `connector-files`.
7. **The existing profile package becomes the first plugin**, inside this repository
   for now (a root `devDependency` so `examples/` resolve it), and later in its own
   private repository.

## Consequences

- Every example pipeline that uses a plugin's engine carries a `plugins:` line naming
  the package, and `connectors list` shows a plugin's engines only with `--plugin` or
  `--all-plugins`.
- `extract`, `auth`, `introspect`, `validate` and `load` need every listed package
  installed where they run, even one whose engine the command does not use. Splitting
  the list by kind is deferred until someone needs it.
- Loading a plugin runs its code with the tool's permissions. Nothing sandboxes it;
  the guide says so.
- Versions are not pinned or fetched: `npm install` is the user's job.
- A project-level plugin list, plugins in `detect`, and plugins that add transform
  steps or auth strategies remain open.
