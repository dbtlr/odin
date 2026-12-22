# odin

Odin is a self-hosted server for a persistent Agent that works across many Threads.

## Planning and review

Read the [principles](docs/principles.md), [architecture constraints](docs/architecture.md), and [glossary](docs/glossary.md) before planning or reviewing. Use the glossary’s terms in code, documents, and task records.

Weigh choices against the principles first, then check the architecture boundaries. Raise conflicts with the owner. Check current behavior in the relevant code, tests, and feature documentation.

Keep a rule only if it guides recurring choices or protects a boundary the code alone does not show. When an agreed rule changes, update it in place. Keep the reasoning and alternatives in task history.

## Checks

Run `pnpm run ready` from the repository root before you report work as done. CI runs the same three steps, then fails if the build changed a tracked file.

Run the app’s tests from `apps/odin`, so its `vite.config.ts` applies. There, `pnpm exec vp test tests/chat-page.test.ts` runs one file. A path given from the root, such as `pnpm exec vp test apps/odin`, skips the app’s configuration: a test with no timeout of its own gets the default 5 seconds in place of the app’s 20, and the slower ones fail.
