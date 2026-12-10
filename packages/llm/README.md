# @portara-io/llm

The Portara model provider.

This package is the only part of Portara that talks to a model API. It holds the Anthropic provider (structured output, prompt cache, refusal fallback), the answer cache on disk, the cost ledger, the taxonomy, and a fixture provider that replays recorded answers so tests need no key and no network.

It is used by the `llm-classify` step of `@portara-io/transform`.

This package is part of [Portara](https://github.com/citytroop/portara#readme). Start with the repository README for the overview and the guides.

## Install

```bash
npm install @portara-io/llm
```

The package is not published yet.

Needs Node 22.12 or later.

## Licence

[Apache-2.0](LICENSE). Copyright 2026 Dimitris Magdalinos.
