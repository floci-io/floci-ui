# Architecture

How a request travels from the browser to a local emulator, and where the code for each layer lives.

![Floci UI architecture](images/floci-unified-ui-architecture.png)

```text
Browser → /api/clouds/* → Cloud Adapter Registry → provider adapter → local runtime
```

The UI knows no cloud, the proxy knows no implementation, adapters translate, runtimes execute. Code lives in `packages/api` (Bun, Hono, AWS SDK v3) and `packages/frontend` (React, Vite).

## Source of truth



[Supported services](services.md) is generated from both, per cloud and per service. After changing either, regenerate it:

    cd packages/api && bun run scripts/service-matrix.ts

The visible console is `Console Home`, `Cloud Explorer` for each catalog service, and the dedicated `/secretsmanager` page. Not every registered adapter is promoted into the visible sidebar for every provider.

## Transitional state

The codebase is in a hybrid stage:


- Unified shell and metadata-driven proxy are the default direction.
- Some AWS workflows still depend on provider-specific panels inside the new shell.
- `Secrets Manager` remains outside Cloud Explorer for now.

## Next cleanup targets

- Move remaining dedicated AWS workflows into Cloud Explorer where practical.
- Keep provider-neutral contracts ahead of new provider-specific UI.
