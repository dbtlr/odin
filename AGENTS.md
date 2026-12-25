# odin

Odin is a self-hosted server for a persistent Agent that works across many Threads.

## Planning and review

Read the [principles](docs/principles.md), [architecture constraints](docs/architecture.md), and [glossary](docs/glossary.md) before planning or reviewing. Use the glossary’s terms in code, documents, and task records.

Weigh choices against the principles first, then check the architecture boundaries. Raise conflicts with the owner. Check current behavior in the relevant code, tests, and feature documentation.

Keep a rule only if it guides recurring choices or protects a boundary the code alone does not show. When an agreed rule changes, update it in place. Keep the reasoning and alternatives in task history.

## Checks

Run `pnpm run ready` from the repository root before you report work as done. CI runs the same three steps, fails if the build changed a tracked file, then runs the browser suite. It also builds the container image and starts it on an empty store.

Run the app’s tests from `apps/odin`, so its `vite.config.ts` applies. There, `pnpm exec vp test tests/chat-page.test.ts` runs one file. A path given from the root, such as `pnpm exec vp test apps/odin`, skips the app’s configuration: a test with no timeout of its own gets the default 5 seconds in place of the app’s 2 minutes, and the slower ones fail.

Run `pnpm run test:browser` as well when you change the chat page’s UI. It builds the app and drives it in headless Chromium at desktop and phone size, so it sees layout, focus and pointer behavior that jsdom cannot. The first time, and after a Playwright update, get the browser with `pnpm --filter @odin/odin exec playwright install --only-shell chromium`. Its tests live in `apps/odin/browser`. Keep it small: put what a component test can show in `apps/odin/tests`.
