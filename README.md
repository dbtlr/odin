# ![Odin — One Agent, many Threads](docs/assets/odin.svg)

Odin is a self-hosted server with a chat app for your desktop and phone. You work with one persistent Agent across many Threads.

Ask the Agent to read a build log. While it works, start another Thread to draft release notes. If Odin runs on a separate machine, both Threads keep going when you close your laptop. Pick up either reply on your phone.

The larger idea is **a chief of staff across your projects**. Suppose Claude Code has a release ready in one repository and Codex is investigating failing tests in another. Both projects depend on the same broken test runner.

Today, you can bring both reports into one Thread and ask what to fix first. The goal is for Odin to spot the connection while you’re away and follow up with both agents.

[Run Odin locally](#run-odin-locally) · [Run Odin on a server](#run-odin-on-a-server) · [Install on your phone](#install-on-your-phone) · [How Odin works](#how-odin-works)

## What you can do today

Each Thread has its own history. You choose which files and messages the Agent sees together.

- **Follow up on a file.** Attach a log or a screenshot. Ask “What failed first?” Come back tomorrow and ask “Which line tells you that?” The Agent can [reopen the original file](docs/thread-store.md#reading-an-attachment-again) in that Thread.
- **Organize your Threads.** Group Threads by Topic and pin the ones you return to. If a reply stops or fails, the Thread moves to **Needs you**. Choose **Send again** to send another copy of your message.
- **Change models mid-Thread.** The next reply uses the new model and the same history. You can also edit the Agent’s name, avatar, instructions, and status phrases in **Settings**.

## Who do your agents ask?

Claude Code and Codex can already build and use command-line apps with [Loom](https://dbtlr.com/projects/loomcli/). In an empty directory, `loom init` gives a coding agent a working command, a test, and a guide to writing commands for that version of Loom. The app can ship its own guide for the next agent that uses it.

Take [Mimir](https://dbtlr.com/projects/mimir/), a Loom app for planning work. Run `mimir overview` in a terminal and you get a readable project summary. Pipe it into a script and you get JSON. With Mimir’s MCP server connected, Claude Code and Codex can call that same command as a tool.

That gives each coding agent a way to check its own project. Who follows up on the shared problem after both coding sessions end?

### Try it with two projects

Run this command in each repository connected to Mimir. Use a different filename for each project.

```sh
mimir overview > project.json
```

Remove sensitive details from both summaries and the build log. Trim each of the three files to 200 KiB or less. Attach them to one Thread, then ask a question like this.

> What could we fix this morning that would unblock the most projects? Show me the evidence in the log and tell me who’s waiting.

You can try the same question with two plain text updates. Odin works without Loom or Mimir.

### What Odin would do next

The [planned workflow](https://dbtlr.com/projects/odin/) brings the reports to Odin automatically. It depends on [shared memory across Threads](docs/memory.md), Connections to external tools, and a way for other agents to send Requests.

- **In the morning**, Odin prepares a scheduled brief by matching blocked tasks in Mimir to an alert from [Heimdall](https://dbtlr.com/projects/heimdall/). Fixing the runner would unblock both projects.
- **When a coding agent asks to deploy**, its Request opens a Thread. Odin explains the delay and brings the proposed fix to your phone for Approval.
- **When the runner recovers**, a recovery alert prompts Odin to follow up with both agents.

The [Policy](docs/configuration.md#the-policy) already decides what can proceed, what needs your Approval, and what’s off limits. The model cannot grant itself access.

## Run Odin locally

You need [mise](https://mise.jdx.dev) and a model provider with an OpenAI-compatible endpoint. From the repository root, install the pinned versions of Node and pnpm, then copy the example configuration for a new installation.

```sh
mise install
pnpm install
cp apps/odin/odin.config.example.json apps/odin/odin.config.json
```

In [the configuration](docs/configuration.md#model-selection), set `agent.model.baseURL` to your provider’s OpenAI-compatible endpoint, including the API version. The example points to Anthropic. Set `agent.model.model` to a model ID that provider serves.

Export your provider’s key in the environment variable named by `apiKeyEnv`. The example uses `ODIN_MODEL_API_KEY`. Keep the key out of the JSON file.

```sh
pnpm dev
```

Open `/chat` at the address the server prints. Choose a theme and send a message. On desktop, select **New Thread** to start another. On a phone, write in the field at the bottom of the Thread list.

The file sets the Agent’s initial values and defines the available providers. After the first start, use the gear in the Thread list to edit the Agent in **Settings**. Odin saves those changes in the Thread store.

## Run Odin on a server

[Deploy Odin](docs/deployment.md) installs the published container image on a host of yours, and covers backup, update and rollback.

## Install on your phone

Use a [dedicated HTTPS address on your tailnet](docs/configuration.md#phone-access), and choose a long, random password for [your login](docs/configuration.md#the-owners-login). Odin does not start with an address and no password.

Stop the development server first. Only one server at a time can use a Thread store. Keep the model key and `ODIN_OWNER_PASSWORD` in the environment, and replace the example address with yours.

```sh
pnpm --filter @odin/odin run build
ODIN_ORIGIN=https://odin.example.ts.net pnpm --filter @odin/odin start
```

For a local check, omit `ODIN_ORIGIN` and `ODIN_OWNER_PASSWORD`, and open `http://127.0.0.1:3000/chat` on the host.

On your phone, connect to the tailnet and open `/chat` at your HTTPS address and log in. In Safari, choose **Share → Add to Home Screen** and open as a web app. In Chrome on Android, choose **Add to Home screen → Install**.

If Odin shows its offline page, reconnect and tap **Retry**. The app never queues messages offline. Reloading discards unsent drafts.

## How Odin works

Odin runs its own agent loop and keeps a [Thread store](docs/thread-store.md) in SQLite. The server owns each Run, so closing a tab leaves it running. **Stop** keeps the reply so far. If the server itself restarts mid-reply, Odin discards the partial reply and continues the Run once from its last recorded step.

A coding session could send Odin a Request, or Odin could delegate a specific coding task to Claude Code or Codex. Either way, Odin would keep the Thread and its history.

The [principles](docs/principles.md) explain what matters when choosing between designs. The [architecture constraints](docs/architecture.md) describe the boundaries, and the [glossary](docs/glossary.md) defines the terms.

## Development

`apps/odin` contains the TanStack Start web app and Node server. `packages/core` contains the Agent runtime built on Effect. The pnpm workspace pins package versions in `pnpm-workspace.yaml`.

`pnpm install` installs a pre-commit hook that runs `vp check --fix` on staged files. Before pushing, run these checks:

```sh
pnpm run ready
```

[Vite+](https://viteplus.dev) checks formatting, lint, and types, then tests and builds each package. CI also checks for changes to tracked files. If the build updates `apps/odin/src/routeTree.gen.ts`, commit the generated file.

CI also builds the container image and starts it on an empty store ([Release Odin](docs/releasing.md)), and it runs the browser suite. `pnpm run ready` leaves out both. Run the browser suite yourself when you change the chat page’s UI:

```sh
pnpm run test:browser
```

The first time, get the browser with `pnpm --filter @odin/odin exec playwright install --only-shell chromium`.
