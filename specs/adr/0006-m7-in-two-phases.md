# ADR-0006: M7 is built in two phases, and a row the model cannot place is kept, not failed

Date: 2026-11-26 · Status: accepted

## Context

The M7 bullet of the original design bundled four abilities into one milestone: a mapping
drafter (`map draft`), the model as an answerer for the M3 interview, the
`llm-classify` transform step, and the `@portara-io/mcp` server, with a report over the
classified data implied by the cost and review lines. Only one of them runs inside a
pipeline and needs a model call from Portara itself: classification. The others are
drafting aids, and a drafting aid does not need a prompt or an API key in Portara at
all, because the client that attaches to an MCP server (Claude Code, Claude Desktop)
already is the model.

The user approved the M7 design on 2026-11-26 and asked for classification first,
because the data to prove it on (417 rows of a real export) is already on disk.

Two further points were settled on the same day. Principle 10 of the original design said
LLM calls "fail closed into exceptions table", and the first draft of the design sent a
row the model could not classify to the failed stream as a terminal failure. The user
ruled against that: failing to classify is never a reason to exclude a row, because
they run a manual process over exactly those rows and need them in the clean output.

## Decision

1. **M7a: `llm-classify` over the Anthropic API.** A new package `@portara-io/llm` holds
   the provider (the only code that talks to the API), the answer cache and a cost
   ledger; the transform engine uses it and nothing else does. The step is a normal
   step in `@portara-io/transform`, which therefore depends on `@portara-io/core` and
   `@portara-io/llm`. `@portara-io/llm` depends on `@portara-io/core` only, and no source or
   destination engine imports it.
2. **M7b: `@portara-io/mcp`.** An MCP server over the commands that already exist
   (`connectors list`, `detect`, `introspect`, `draft`, `validate`, a preview, the
   transform catalog, an explicit samples tool, and the list of rows M7a left
   unclassified). It holds no prompt and no model code, and needs no API key: the model
   is the client's.
3. **The report is parked as a possible M7c.** A plain command over the classified
   data, and a model-written narrative as a chat over the MCP server, would add no
   model code to Portara. It is not scheduled.
4. **The optional binder, M6, is scheduled after M7.** Its design is unchanged; it moves
   behind M7a and M7b. Numbering is kept as ADR-0005 did for M5.75: M6 and M8 keep their
   numbers and every existing reference stays correct, with the M6 bullet annotated.
5. **A classification failure marks the row, it never excludes it.** Every model-side
   outcome keeps the row in the clean output: no answer, a truncated answer, a
   duplicate answer, a malformed answer, a category outside the taxonomy, a confidence
   below `minConfidence` (the default `onLowConfidence: unclassified`), a provider
   outage, a refusal, and an open-mode name that clashes with another place in the
   discovered taxonomy. The row carries `categoryMethod: unclassified`,
   `categoryGroup`, `category`, `categoryDetail` and `categoryConfidence` set to
   `null`, a `categoryNote` giving the reason, and `needs-review` added to `flags`.
   `categoryMethod == 'unclassified'` is the filter for the user's manual process. The
   schema contract is unchanged: a malformed answer is still rejected, and the row it
   was for is marked. The only terminal row failure the step produces is a `when`
   expression that throws, which is a recipe bug, not a classification outcome.
6. **The cache keeps what the model said.** An item with no valid answer (no answer,
   truncated, duplicate, provider unavailable, refusal) is not cached and is asked
   again on the next run. An answer that was returned but rejected (bad shape, outside
   the taxonomy, low confidence) is cached as returned, so a rerun marks the same rows
   with zero calls.

## Consequences

- `--answerer claude` (the model answering the `portara draft` interview), `portara map
  draft`, `portara transform draft` and `portara report` are not built. Drafting
  recipes with a model is M7b's job, in the client, over MCP.
- The user-facing message `llm-classify arrives with M7` in
  `packages/transform/src/compile.ts` is gone: `llm-classify` is a registered step, and
  `portara validate` checks its options (names, the `send` allow-list, at most one
  open-mode step) like any other.
- Design principle 10 is amended: a row the model cannot place is
  kept and marked for manual review. The "exceptions table" half of the principle waits
  for the binder; until then nothing the step does goes to the failed stream.
- The `retryable` error class stays for scripts. The step never uses it: it marks rows
  instead of failing them, so there is nothing for a replay to retry except by running
  the step again, which the cache makes free for everything already answered.
- The step reads the API key only from the recipe's `apiKey` (always `${env.NAME}`) or
  `ANTHROPIC_API_KEY`. The endpoint is pinned. With no key and rows to send the run
  stops before any call with exit `4`, the code a source engine uses for a missing
  credential.
- Proof: `scripts/verify-m7a.sh`, with a fixture provider (`PORTARA_LLM_FIXTURE`), no
  network. The first live run, on a real export, is a manual step with the
  user's key and is recorded in `docs/verification.md` when it happens.
