# Odin

Odin is a self-hosted server that hosts persistent Agents. Its first Agent operates a fleet of machines and acts as chief of staff across projects. Odin is also an experiment in building an agent framework and its chat UI.

## Documentation

- [Glossary](docs/glossary.md): the domain model and its terms.
- [Decisions](docs/decisions/README.md): the Architecture Decision Records.
- [Configuration](docs/configuration.md): server startup, phone access, offline behavior and Agent configuration.
- [Thread store](docs/thread-store.md): how Odin records Agents, Threads, Inputs, Runs, and their events.

## Install Odin on a phone

After [setup](#development), stop the development server. From the repository root, build and start one Odin server with the configured model key in its environment.

```sh
pnpm --filter @odin/odin run build
ODIN_ORIGIN=https://odin.example.ts.net pnpm --filter @odin/odin start
```

Replace the example origin with your dedicated, owner-only tailnet HTTPS address. [Configure the proxy and listener](docs/configuration.md#serving-the-built-app) before connecting. For a local check, omit `ODIN_ORIGIN` and open `http://127.0.0.1:3000/chat` on the same machine.

On the phone, connect to the tailnet and open `/chat` at the HTTPS address. In Safari, choose **Share → Add to Home Screen** and open as a web app. In Chrome on Android, choose **Add to Home screen → Install**. The installed app opens chat in its own window. If Odin is unreachable, reconnect to the tailnet and tap **Retry**.

## Development

The repository is a pnpm workspace. [Vite+](https://viteplus.dev) (`vp`) runs formatting, linting, type checks, tests, and builds.

| Path            | Contents                                                     |
| --------------- | ------------------------------------------------------------ |
| `apps/odin`     | The Odin server and its web app, on TanStack Start and Node. |
| `packages/core` | Odin's runtime, built on Effect.                             |

[mise](https://mise.jdx.dev) pins the Node and pnpm versions in `mise.toml`. Package versions are pinned exactly in the catalog in `pnpm-workspace.yaml`.

1. Install the pinned tools:

   ```sh
   mise install
   ```

2. Install the dependencies. This also installs the Git pre-commit hook, which runs `vp check --fix` on staged files.

   ```sh
   pnpm install
   ```

3. Configure the Agent. Copy the example configuration, then edit the copy as [Configuration](docs/configuration.md) describes:

   ```sh
   cp apps/odin/odin.config.example.json apps/odin/odin.config.json
   ```

4. Start the development server, with the model's API key in the variable that the configuration's `apiKeyEnv` names:

   ```sh
   ODIN_MODEL_API_KEY=<your key> pnpm dev
   ```

   Open `/chat` on the address the server prints. Send a message to start a Thread. On desktop, choose **New Thread** to start another. On a phone, return to the list and write in the field at the bottom.

   Switching Threads leaves each Run going. Open a Thread again to follow its reply. **Stop** keeps the reply so far. **Send again** sends another copy of the last message in that Thread. Unsent drafts stay in the tab while switching Threads and disappear on reload.

   Open the gear in the Thread list to edit Identity, Instructions, Model or Status phrases. The [configuration file](docs/configuration.md) supplies initial values and defines the providers the server offers. Subsequent edits live in the Thread store.

Run the checks before you push:

```sh
pnpm run ready
```

`ready` runs `vp check` (format, lint, and type check), then each package's `test` and `build` scripts. CI runs the same checks, then fails if the build changed a tracked file. The build regenerates `apps/odin/src/routeTree.gen.ts`, so commit that file when `git status` shows it changed.
