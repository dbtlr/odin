# Configuration

Environment variables configure the built server’s listener, its expected origin and the owner’s password. The Odin server initializes its Agent from a JSON configuration file. The file holds no secrets: it names the environment variable that holds each secret.

## Serving the built app

After building, run `pnpm --filter @odin/odin start` from the repository root. This runs one Node process in `apps/odin`. It serves the built client and TanStack Start handler through `srvx`. It opens the Thread store at startup for [recovery](thread-store.md#recovery-at-boot), even when no browser connects. Run only one process per store, including development and preview servers. A second one is refused until the first stops ([The server's claim](thread-store.md#the-servers-claim)).

The built server reads these environment variables at startup. They are independent of the Agent configuration file.

| Variable              | Default                           | Accepted values                                                                                                                                                          |
| --------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ODIN_BIND`           | `127.0.0.1`                       | IPv4 loopback `127.0.0.1`, IPv6 loopback `::1`, or `0.0.0.0` for [a container](#in-a-container).                                                                         |
| `ODIN_PORT`           | `3000`                            | A decimal port from 1 to 65535.                                                                                                                                          |
| `ODIN_ORIGIN`         | Local HTTP origin of the listener | The HTTPS origin on the tailnet, such as `https://odin.example.ts.net`. An optional port and trailing slash are allowed. Omit credentials, paths, queries and fragments. |
| `ODIN_OWNER_PASSWORD` | None                              | The password of the [owner's login](#the-owners-login), 16 to 256 characters with no line break. Required with `ODIN_ORIGIN`.                                            |

Unset variables take the defaults, except that `ODIN_BIND` set to `0.0.0.0` requires `ODIN_ORIGIN`, and `ODIN_ORIGIN` requires `ODIN_OWNER_PASSWORD`. A setting that is required and missing, invalid or empty fails startup, and the error names the variable. Odin validates all four settings and binds the listener before loading the server entry. A validation or bind failure leaves the Thread store untouched. If the port is busy, stop the other listener or choose another port. The server never selects a different port on its own.

`SIGTERM` and `SIGINT` end the server at once. As process 1, as in a container, it exits with code 143 or 130, and a name lookup that DNS has not answered can delay that by some seconds. It does not wait for Runs: [recovery](thread-store.md#recovery-at-boot) continues or ends each one at the next start.

### In a container

Inside a container, loopback cannot be reached from outside it. Set `ODIN_BIND` to `0.0.0.0` there, and set `ODIN_ORIGIN` and `ODIN_OWNER_PASSWORD`. Without either, startup fails and names it. Publish the port on the host's loopback address only, for the [proxy](#phone-access) to forward to, because the port itself has no encryption. The Host and Origin checks below apply as they do on loopback.

### Health

`GET /health` says whether the server can work. It opens the Thread store if it is not open yet, as any request that needs the store does.

| Answer | Body                                                  | Meaning                                                                                            |
| ------ | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| 200    | `{ "status": "ok", "version": "<version>" }`          | The Thread store is open.                                                                          |
| 503    | `{ "status": "unavailable", "version": "<version>" }` | The configuration cannot be read or the store cannot be opened. The server's log gives the reason. |

The answer names nothing else. The server logs why the store did not open at start, and again when the reason changes. Repeated checks do not repeat the reason, but a warning about a section of the configuration can repeat with each try. `/health` does not check the model, a Connection or a notification channel.

A health check can use the listener's own address, such as `http://127.0.0.1:3000/health`. For `GET` and `HEAD` requests to exactly `/health`, as the address was sent, the listener also accepts `127.0.0.1`, `[::1]` or `localhost` as the Host, with any port, because a container's published port can differ from `ODIN_PORT`. The Origin check still applies, and so does the Host check for every other name, method and path.

### Phone access

Put a tailnet-only HTTPS proxy in front of Odin. Give Odin a dedicated origin. Forward the entire site to the listener over HTTP, preserve the original Host header and stream responses without buffering. Set `ODIN_ORIGIN` to the address the phone opens, and `ODIN_OWNER_PASSWORD` for the login. The proxy handles certificates and keeps Odin off the public internet. Setting the origin alone does not publish Odin or verify tailnet membership. The proxy needs no rule about who may open what: the login and each Caller's key decide that.

### The owner's login

With `ODIN_OWNER_PASSWORD` set, Odin shows and changes nothing of yours until you log in. Logged in, you are the owner, with everything, in any browser on any device. Use a long, random password and keep it in a password manager. Anyone who can read the server's environment, its Thread store or its memory files needs no login, so keep the host trusted.

- **How long it lasts.** 30 days from its last use, in each browser. An open Odin page counts as use.
- **Log out** is the last entry in **Settings**, and is absent when no password is set. It ends the login in that browser and clears the browser's HTTP cache of Odin, where attachments are kept. The theme and the offline page stay. A reply that is already streaming to another page of that browser goes on until it ends.
- **Changing the password.** Change the variable and restart. Every login ends, because a login counts only under the password it was made with. This is also the way back in after losing the password. Do not go back to an earlier password: its logins from the last 30 days would count again.
- **Wrong passwords.** After 10 wrong passwords within 15 minutes, from anywhere, Odin refuses every try, the right password included, until the oldest is 15 minutes old. While it refuses, a try is not checked and does not count. A password that Odin accepts, or a restart, clears the count. Whoever can reach `/login` can cause this, which keeps you from logging in anew for a while. Browsers that are logged in are not affected.
- **When a login ends while a page is open**, the page asks for the password in place. What you were writing is still there afterwards.

Without a login, a page leads to `/login` and, after the password, to the address you asked for, such as the Approval a notification links to. An API request gets 401. Odin follows only addresses of its own, and otherwise opens `/chat`.

Only these need no login, and none shows anything of yours:

| Request                                          | For                                                          |
| ------------------------------------------------ | ------------------------------------------------------------ |
| `GET /login`, `POST /api/login`                  | Logging in.                                                  |
| `GET /health`                                    | A [health check](#health).                                   |
| `GET /sw.js`                                     | The service worker, which holds the offline page.            |
| `GET /manifest.json`, `/icons/…` and `/assets/…` | The built app's own code, fonts and icons.                   |
| `POST /mcp/pair`, `POST /mcp/pair/key`           | [Pairing](#pair-a-caller), which you approve once logged in. |

`GET` covers `HEAD`. Every other request is refused without a login, a new route included. `/mcp` takes a Caller's key and never the login. A Caller's key opens nothing but `/mcp`.

**When the Thread store is not open**, for any reason, Odin can check neither a login nor a key. With a password set, pages then lead to `/login`, which answers a password with a note that Odin can't log you in now, and API and `/mcp` requests get 503 with no reason. The server's log has the reason.

Leave both `ODIN_OWNER_PASSWORD` and `ODIN_ORIGIN` unset to use Odin on its own host alone, without a login. Then every program on the host that can reach the listener acts as the owner.

The development and preview servers require the login too when `ODIN_OWNER_PASSWORD` is set. They have no startup check, so with a password that startup would refuse, or with `ODIN_ORIGIN` and no password, they refuse everything that needs a login, and the log names the variable. They also serve files of the checkout that no login protects, the configuration file included. Use them for development on your own host only.

The Thread store keeps a hash of each login's token, keyed by the SHA-256 of the password. It keeps neither the token nor the password, and nothing else made from the password. The browser holds the token in a cookie that scripts cannot read, that goes only to Odin's exact host, and with `ODIN_ORIGIN` only over HTTPS. Odin refuses to be shown inside another site's page.

The listener accepts only the expected Host (including a non-default port) and rejects a supplied Origin that differs from the expected origin. A [health check](#health) may also name a loopback Host. Without `ODIN_ORIGIN`, use the literal loopback address, such as `http://[::1]:3000` for IPv6. These checks apply to the built server. The development and preview servers refuse a supplied Origin too when its host is not the one the request names. Use separate origins for development and the installed app.

### Launch and offline behavior

The web app manifest gives the installed app a stable identity and opens `/chat` in standalone mode. Changing the Agent's name or avatar leaves the installed Odin name and icon intact.

Open chat online once to let the service worker activate. On subsequent visits it tries the network for a navigation to `/chat`, including a Thread or settings link. A network failure or a gateway response with status 502, 503 or 504 shows the offline page. **Retry** loads the same URL again. Other HTTP responses pass through. Before activation or if the browser removes site data, the browser handles connection errors.

Only the generic offline page and its resources need to be available offline. The worker never saves chat pages, Threads, settings or API responses and never queues a send. API requests and live streams go straight to the network. A Run continues on the server when the phone disconnects. Reloading can still lose an unsent draft.

## Where the file is

The server reads the file at the path in the `ODIN_CONFIG` environment variable. A relative path resolves against the server's working directory. When `ODIN_CONFIG` is not set, the server reads `odin.config.json` in its working directory. Under `pnpm dev`, the working directory is `apps/odin`.

`apps/odin/odin.config.example.json` is a starting point. Copy it to `apps/odin/odin.config.json`, which Git ignores, and edit the copy.

## The file

```json
{
  "agent": {
    "name": "Odin",
    "instructions": "You are Odin, a chief of staff. Answer briefly and plainly.",
    "model": {
      "provider": "openai-compatible",
      "baseURL": "https://api.anthropic.com/v1",
      "model": "claude-sonnet-5-5",
      "apiKeyEnv": "ODIN_MODEL_API_KEY"
    }
  }
}
```

The file defines one Agent, under `agent`. A later change that hosts several Agents changes this shape.

| Field                | Type            | Meaning                                                                                                                      |
| -------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `agent.name`         | non-empty text  | Initial display name and permanent Agent id at setup.                                                                        |
| `agent.instructions` | non-empty text  | The Agent's instructions. Each Run sends them as the system prompt.                                                          |
| `agent.model`        | model selection | The model that the Agent's Runs call, and how the Odin server reaches it.                                                    |
| `agent.avatar`       | text            | Optional. The Agent's avatar image, as a file path or a URL. See [The Agent's identity](#the-agents-identity).               |
| `agent.color`        | text            | Legacy. Accepted for existing files and ignored. See [Chat themes](#chat-themes).                                            |
| `agent.phrases`      | object          | Optional initial [status phrases](#status-phrases).                                                                          |
| `providers`          | array           | Optional extra [model providers](#provider-menu).                                                                            |
| `store`              | object          | Optional. Where the Thread store keeps its data.                                                                             |
| `store.file`         | non-empty text  | The Thread store's SQLite database file. Defaults to `odin.db`.                                                              |
| `policy`             | object          | Optional. The [Policy](#the-policy)'s first table, read only to set up a new Thread store.                                   |
| `notification`       | object          | Optional. Where Odin sends a [notification](#notifications) when an Approval waits for the owner.                            |
| `memory`             | object or false | Optional. [Shared memory](#memory) across Threads, enabled by default.                                                       |
| `compaction`         | object          | Optional. [Model context windows and working brief model](#compaction).                                                      |
| `judge`              | object          | Optional. The [Judge](#the-judge)'s model and timeout.                                                                       |
| `connections`        | array           | Optional. The external MCP servers Odin can reach, as [Connections](#connections).                                           |
| `agent.connections`  | array of text   | Optional. The names of the [Connections](#connections) the Agent may use. With none, it uses none.                           |
| `mcp`                | object          | Optional. The tools Odin can serve to paired Callers. See [Odin's MCP server](#odins-mcp-server). With none, it serves none. |

A relative `store.file` resolves against the server's working directory, like `ODIN_CONFIG`. The server creates the file when it does not exist. SQLite also keeps `-wal` and `-shm` files beside it, and the server keeps an empty `.lock` file there for [its claim](thread-store.md#the-servers-claim). Git ignores `odin.db` and those files. See [thread-store.md](thread-store.md) for what the store holds.

## Setup and later edits

On first open, including the first upgrade from a version without settings, keep the existing configuration in place. Odin uses the configured name to find the Agent's existing Threads. It saves all four settings sections together in the database. That original name stays the Agent's internal id. Change the display name from **Settings → Identity** as often as needed. A rename keeps every Thread, including any with a Run in progress.

From then on, use the gear in the Thread list. Each section saves independently. A saved change survives restart and takes effect without restarting the server. A running Run keeps its original model and instructions. A new Run, and a Run that continues after a restart, uses the latest saved choices. Another device can edit a different section independently. If it has changed the same section, the server refuses the older edit. Keep a copy of any text you want to reuse, then choose **Discard** to load the current value. Drafts survive navigation within the page and disappear on reload.

Keep the JSON file valid. The server still uses its database path and provider definitions on every boot. Editing the initial name, instructions, model id, avatar or phrases in that file no longer changes saved sections. Pointing at a new database starts a separate setup.

The Odin server rejects a field that is not in this reference, so a misspelled field fails instead of being ignored. The `compaction`, `memory`, `policy`, `notification`, `connections` and `mcp` sections are exceptions. Invalid [Compaction](#compaction) settings warn and fall back to defaults. Invalid [memory](#memory) settings warn and disable only the memory provider. For the others, a rule the server cannot read warns and never fails the file (see [The Policy](#the-policy)), a `notification` section it cannot read warns and sends nothing (see [Notifications](#notifications)), and a Connection it cannot read warns and is left out (see [Connections](#connections)). An `mcp` section it cannot read warns and serves nothing (see [Odin's MCP server](#odins-mcp-server)).

`connections`, `agent.connections` and `mcp` are server configuration, like `providers`: the server reads them on every boot, and editing them takes effect at the next restart. They are not a section of the Agent's saved settings.

## The Policy

The Policy decides every tool call before it starts. It gives each call one of four outcomes. The table says what each does to a call in a Run. A call to [Odin's MCP server](#odins-mcp-server) runs only on `allow`.

| Outcome  | What happens                                                                                                                                                                                 |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `allow`  | The call runs, unless the tool's own check raises it to an ask (below).                                                                                                                      |
| `review` | A [Judge](#the-judge) reads the call, and lets it run or raises it to an ask, which waits for the owner's Approval as `ask` does. A call the tool's own check raises asks without the Judge. |
| `ask`    | The Run waits for the owner's Approval. If the owner declines, Odin tells the model. A Policy denial before the call starts still blocks an approved call.                                   |
| `deny`   | The call does not run, and the model is told that the Policy denies it.                                                                                                                      |

The Policy reads only who is behind the call (its Principal), the tool, and its Tool class. It never reads a request, a tool call's arguments or a reply, so nothing the model writes can lower an outcome. A tool Odin defines may also carry its own check, which can only raise a call to an ask, and a review it raises skips the Judge: `rename_thread` and `move_thread` ask before they change a title or a Topic the owner set ([thread-store.md](thread-store.md#the-owners-choices)).

**The file sets the table up once.** The `policy` section is read when the server opens a Thread store that holds no Policy table, and that table is recorded in the store. From then on the owner edits the rules on the Policy page in Settings, and the store keeps every table saved ([thread-store.md](thread-store.md#editing-the-policy)). A later change to the `policy` section does nothing. When the file has a `policy` section whose rules, readable or not, differ from the stored table's, the server logs a warning at start. Removing the section silences this mismatch warning. Warnings about the stored rules still appear.

```text
The policy section of the configuration file differs from the Policy in the Thread store, which Odin uses. Edit the Policy in Settings; Odin reads the file's policy section only to set up a new Thread store.
```

A store that recorded a table from the file before this version keeps that table as its own. Its last start recorded the file's table, so the file's rules at that start are the stored rules.

### The table

The optional top-level `policy` object holds a `rules` list. The Policy page edits the same rules and shows them in words. The Principal and tool determine which calls a rule matches. An omitted selector matches anything. A Workspace name limits what the rule can do until Odin can identify a call’s Workspace.

```json
{
  "policy": {
    "rules": [
      { "tool": "delete_thread", "outcome": "ask" },
      { "principal": "caller", "toolClass": "reversible-scoped", "outcome": "deny" },
      { "principal": { "caller": "ci" }, "toolClass": "reversible-scoped", "outcome": "allow" }
    ]
  }
}
```

| Field       | Value                                                                                                                                                                                                                    |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `principal` | Optional. A kind: `owner`, `caller`, `schedule` or `trigger`. Or one named Principal, as an object with one key: `{ "caller": "ci" }`, `{ "schedule": "nightly" }` or `{ "trigger": "deploys" }`. The owner has no name. |
| `tool`      | Optional. The name of one tool.                                                                                                                                                                                          |
| `toolClass` | Optional. A Tool class: `read`, `reversible-scoped` or `consequential`. A rule names a tool or a Tool class, not both.                                                                                                   |
| `workspace` | Optional. The name of a Workspace. The rule can only [tighten the outcome](#workspace-rules) for matching calls everywhere.                                                                                              |
| `outcome`   | Required. `allow`, `review`, `ask` or `deny`.                                                                                                                                                                            |

The owner in chat is the Principal `owner`. A Schedule's execution is the Principal `schedule`, named by the Schedule's stable id, which never changes when the Schedule is renamed or moved: `{ "schedule": "disk-check" }` matches that Schedule alone. A direct call to [Odin's MCP server](#odins-mcp-server) and the Run of a [Request](#requests) have the Principal `caller`, named by the name the owner approved at [pairing](#pair-a-caller). A rule can name a Caller before it pairs. Triggers do not exist yet; rules can name them ahead of time.

### Which rule decides

First consider only matching rules without a Workspace name.

1. On each column, a name is more specific than a kind or a Tool class, and a kind or a Tool class is more specific than leaving the column out.
2. A rule outranks another only when it is at least as specific on every column and more specific on at least one. For example, `{ "principal": { "caller": "ci" }, "tool": "delete_prod" }` outranks both `{ "principal": "caller", "tool": "delete_prod" }` and `{ "principal": { "caller": "ci" }, "toolClass": "consequential" }`.
3. The rules that no other matching rule outranks tie, and a tie takes the strictest outcome, in the order `deny`, `ask`, `review`, `allow`. So `{ "principal": "caller", "tool": "delete_prod", "outcome": "deny" }` and `{ "principal": { "caller": "ci" }, "toolClass": "consequential", "outcome": "allow" }` tie for the Caller `ci` calling `delete_prod`, and the call is denied.

If no such rule matches, start with the matching default row.

| Principal           | `read` | `reversible-scoped` | `consequential` |
| ------------------- | ------ | ------------------- | --------------- |
| `owner`             | allow  | allow               | review          |
| `schedule`          | allow  | review              | ask             |
| Any other Principal | allow  | ask                 | ask             |

A store set up from a file with no `policy` section starts with no rules, so the default rows decide every call until the owner adds one. The default rows belong to the server and cannot be edited. The rows are recorded as `owner-read`, `owner-reversible-scoped`, `owner-consequential`, `schedule-read`, `schedule-reversible-scoped`, `schedule-consequential`, `any-read` and `any-other`.

**A Schedule's fixed action.** Only the scheduler can use an [advance approval](#versions-and-reports), once per firing for the exact tool, arguments and enforced version. It can satisfy a Schedule default of `review` or `ask`, giving `allow` before Workspace restrictions and the unreadable-rule check. It never overrides an explicit rule or a tool’s own check. A Judge reviewing the call still sees the approved action. A different tool, different arguments, a missing or changed version and every call the Agent makes follow ordinary Policy. See [Schedules](thread-store.md#schedules).

### Workspace rules

Odin cannot identify a call’s Workspace yet. It accepts a valid Workspace name at setup and on save, keeps the name through edits and warns about each such rule at every start. The Policy page explains the effect under the rule's sentence and in its editor, even if its Connection is unavailable. The same behavior applies to rules already in the Thread store.

After deciding the call without Workspace rules, apply the strictest outcome from **all** Workspace rules matching the Principal and tool, regardless of the Workspace name or rule specificity. Change the decision only when that outcome is stricter. The restriction applies everywhere the Principal and tool match.

| Workspace outcome | Effect                                                       |
| ----------------- | ------------------------------------------------------------ |
| `allow`           | Grants no access. Other rules and defaults still decide.     |
| `review`          | Sends an allowed call to the Judge. An ask or denial stands. |
| `ask`             | Requires the owner’s Approval unless the call is denied.     |
| `deny`            | Blocks the call even when a more specific rule allows it.    |

For example, a Schedule’s consequential call normally asks. A Workspace `review` leaves that ask in place. If an exact advance approval satisfies the default, the same Workspace rule requires review. A Workspace `allow` alone would leave the approved call free to run.

A valid Workspace name does not make a rule unreadable. Apply the unreadable-rule check below after Workspace restrictions. The tool’s own check can still raise an allow or review to an ask.

### A rule the server cannot read

A rule is unreadable when it is not an object, has a field the table above does not list, names a Principal, a Tool class or an outcome the server does not know, names a tool or a Workspace with something other than non-empty text, names both a tool and a Tool class, or has no outcome. A `policy` value that is not an object, whose `rules` is anything but a list, or that has a field other than `rules`, makes the whole section unreadable. `rules` is optional: a `policy` object without it has no rules, and the default rows decide every call.

An unreadable rule never fails the file. It can reach the stored table only when the file sets the table up; the Policy page refuses to save a rule it cannot read. While the stored table holds one, the server logs a warning at each start that names the rule by its place in the list, counted from 1, and says what is wrong with it, for example:

```text
The policy’s rule 2 cannot be read: it names the Tool class "destructive", which is not read, reversible-scoped or consequential. The other rules still apply. Until the rule is fixed, every tool call that is not denied asks the owner first, except reads in the owner’s chats and Schedules. Direct calls are refused.
```

While any rule is unreadable, the readable rules and the default rows still decide each call, with one change: an outcome of `allow` or `review` becomes `ask`, because the unreadable rule might have denied or asked about anything. A `deny` stays `deny`. A read keeps its outcome when the owner in chat or a Schedule makes it, so a broken denial on such a read leaves it allowed if the readable rules and defaults allow it.

A Caller's read has no such exception. In the Run of a [Request](#requests) it waits for the owner's Approval. A [direct call](#odins-mcp-server) cannot wait, so Odin refuses it and tells the Caller that a rule in the Policy cannot be read and that the owner must fix or remove it. The Caller is not told which rule or what it says.

To lift this, remove the rule on the Policy page, adding a readable rule in its place when one is meant. The save takes effect at once.

Each tool call is decided under the table stored when it is decided, so a save applies to the next call, also in a Run that has already started. The record of each call in a Run names the table, the rule and the outcome that decided it. See [The Policy's records](thread-store.md#the-policys-records).

## Memory

Omit `memory` for [Markdown memory](memory.md) beside the Thread store, including on upgrade. Set `"memory": false` to disable the provider, its tools and daily consolidation. The Agent still loads and can edit its [two local briefs](memory.md#agent-briefs). Changes take effect on restart. The server needs write access beside the database. Include its sibling `.memory` directory in private backups.

With Markdown, on days when memory has changed or the latest attempt failed, the background model receives saved notes and the profile for consolidation. Notes that outgrow the model's window are sent in [several batches](memory.md#daily-consolidation). The window comes from [`compaction.windows` and `compaction.fallbackWindow`](#compaction). By default this uses the Agent's current provider and model, including later changes in Settings. To keep a fixed selection, name a [configured provider](#provider-menu) and model id.

```json
{
  "memory": {
    "provider": "markdown",
    "model": { "provider": "Default", "model": "small-model" }
  }
}
```

Both Markdown fields are optional. To use Hindsight instead, configure the API root and a bank dedicated to this Agent. Use a different bank for each Agent. Keep the destination stable while calls are pending. Use HTTPS outside loopback.

```json
{
  "memory": {
    "provider": "hindsight",
    "baseURL": "http://127.0.0.1:8888",
    "bank": "chief-of-staff",
    "apiKeyEnv": "HINDSIGHT_API_KEY"
  }
}
```

`baseURL` is an HTTP or HTTPS URL without credentials, query or fragment. Odin appends `/v1/default/banks/<bank>` and the operation path. Use letters, digits, underscores or hyphens for `bank`. Omit `apiKeyEnv` for an unauthenticated server. Otherwise set the named environment variable to the bearer token. A missing key or invalid setting warns and disables the provider until corrected and restarted. There is no fallback to another bank or provider. Hindsight uses its own models. Omit `memory.model` when using Hindsight. Setting it disables the provider.

## Compaction

Odin automatically [compacts a long Thread](thread-store.md#compaction). The optional top-level `compaction` object is read on startup. For example, this gives the Agent’s model a known window and pins a separate model to write the working brief.

```json
{
  "compaction": {
    "fallbackWindow": 128000,
    "windows": [
      { "provider": "Default", "model": "claude-sonnet-5-5", "tokens": 200000 },
      { "provider": "Default", "model": "brief-model", "tokens": 128000 }
    ],
    "model": { "provider": "Default", "model": "brief-model" }
  }
}
```

Use the exact provider name and model id. Set each window to the total context capacity in tokens for that endpoint. The catalog supplies no limits. For Compaction, two windows matter: that of the Agent’s current model, which decides when to compact and how much to keep, and that of the model that writes the brief, which decides how much history one call takes. They are the same entry when `model` is omitted. [Memory consolidation](memory.md#daily-consolidation) uses the same settings to size its batches, by the window of the memory model. An unknown window of any of these uses `fallbackWindow` (128,000 by default) with a server warning. At that default, the estimated trigger is 96,000 input tokens and a Compaction done in one pass aims for about 48,000. Several passes stop as soon as the input is below the trigger. A lower limit may be needed for smaller models.

Omit `model` to use the Agent’s current provider and model. An override sends the history to that provider. A writer with a smaller window covers the history in [several passes](thread-store.md#compaction). Its window must hold the previous brief and at least the next whole earlier Run, so choose a model with room for your longest Runs. A bad Compaction setting warns and falls back to defaults. A valid override whose model call fails follows the [failure rule](thread-store.md#compaction).

## The Judge

The Judge reads each call the Policy marks `review`, unless the tool's own check raised it to an ask, and lets it run or raises it to an ask ([thread-store.md](thread-store.md#the-judge)). It is one small Model call per reviewed call. The optional top-level `judge` object selects the model it calls and how long one call may take:

```json
{
  "judge": {
    "model": { "provider": "Fleet gateway", "model": "claude-haiku-5-5" },
    "timeoutSeconds": 20
  }
}
```

| Field            | Value                                                                                                                                                                                                                                            |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `model`          | Optional. The Judge's model selection: `provider`, the name of a configured provider (`Default` is the endpoint in `agent.model`, and any other name comes from [`providers`](#provider-menu)), and `model`, the model id that provider expects. |
| `timeoutSeconds` | Optional. A positive number: how long one Judge call may take before it counts as unanswered and the call asks the owner. Defaults to 30.                                                                                                        |

With no `model`, the Judge calls the Agent's own model: the provider and model saved in **Settings → Model**. A selection names its model in this file and is not changed from Settings. A `provider` that names no configured provider fails the file, and the error names the provider and lists the configured ones. The Judge's key is read from the `apiKeyEnv` of its provider when it is called; a key that is not set does not stop a Run, but each reviewed call then asks the owner, with a reason that says the Judge could not be read. A small, fast model suits the Judge: it answers one short JSON object.

`pnpm --filter @odin/core eval:judge` runs the Judge's example calls against the model this section selects, or else against `agent.model`, and prints each verdict with its reason. Set `ODIN_CONFIG` to the file it should read.

## Connections

A Connection is an external MCP server whose tools the Agent may call. The optional top-level `connections` array defines each one, and `agent.connections` names the ones the Agent may use. The Agent is offered the tools of the Connections it names, and only those: a Connection it does not name is never started, and the Agent can neither see nor call its tools.

For example, beside the `agent` fields shown in [The file](#the-file):

```json
{
  "agent": {
    "name": "Odin",
    "connections": ["mimir", "tracker"]
  },
  "connections": [
    {
      "name": "mimir",
      "stdio": { "command": "mimir", "args": ["mcp"], "env": ["MIMIR_HOME"] },
      "tools": { "list": "read", "get": "read", "create_task": "reversible-scoped" }
    },
    {
      "name": "tracker",
      "http": {
        "url": "https://tracker.example/mcp",
        "headers": { "Authorization": "TRACKER_MCP_AUTHORIZATION" }
      }
    }
  ]
}
```

| Field   | Value                                                                                                                                                                                         |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`  | Required. Lowercase letters, digits and hyphens, starting with a letter, at most 24 characters. Distinct across the array. It prefixes the Connection's tool names and names it in Approvals. |
| `stdio` | A server that Odin starts as a child process and talks to over its standard input and output. See below.                                                                                      |
| `http`  | A server that Odin reaches over Streamable HTTP. See below.                                                                                                                                   |
| `tools` | Optional. The [Tool class](#the-table) of each of the server's tools, by the name the server gives it: `read`, `reversible-scoped` or `consequential`.                                        |

A Connection has exactly one of `stdio` and `http`.

**`stdio`.** `command` is the program: a path, or a name that Odin looks up on the server's `PATH`. `args` is an optional list of its arguments, and `cwd` an optional working directory, which resolves against the server's working directory. The child does not inherit the server's environment, so the model keys and every other secret in it stay with the server. It receives only the variables named in the optional `env` list, each with the server's value, and a variable the server does not have is left out. Name `HOME` or `PATH` there when the program needs them. What the child writes to its standard error goes to the server's.

**`http`.** `url` is the server's MCP endpoint, an http or https URL. `headers` is an optional object from a header's name to the name of the environment variable that holds its value, so a token never sits in the file. For a bearer token, set the variable to the whole header value, such as `Bearer abc123`. Each variable is read when Odin connects.

Every value in `env` and `headers` is a variable name: letters, digits and underscores, not starting with a digit, as for `apiKeyEnv`.

### The tools the Agent sees

The Agent sees each tool of a Connection as the Connection's name, an underscore and the server's name for the tool: the server `mimir`'s tool `create_task` is `mimir_create_task`. That full name is the one a [Policy rule](#the-table)'s `tool` names. The model is offered the server's description and input schema as the server lists them. The server checks a call's arguments against its schema when the call runs.

**Input schema check.** Odin checks a call's arguments against the listed input schema before it asks the owner, consults the Judge or runs the call. A call whose arguments are not a JSON object, or do not fit the schema, fails without doing any of those, and the model is told what does not fit, so it can correct the call. A call that fits is still decided by the [Policy](#the-policy). The arguments are passed on as the model wrote them: no value is converted and no default is filled in. A tool that lists no schema is not checked.

Odin refuses only what cannot fit. It checks these keywords and leaves every other one to the server, among them `anyOf`, `oneOf`, `allOf`, `not`, `if`, `format`, `pattern` and `multipleOf`:

- `type`, `nullable`, `required`, `properties`, `additionalProperties`, `items` and `prefixItems`.
- `enum` and `const`, unless they name a list or an object.
- `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `minLength`, `maxLength`, `minItems` and `maxItems`.
- `$ref`, without the keywords beside it.

It does not check `additionalProperties` beside `patternProperties` or a property named `__proto__`, or the value of a property named like a member every JavaScript object has, such as `constructor`.

The schema's `$schema` picks draft 2020-12, which a schema without one gets, draft 2019-09, draft-07 or draft-06. When Odin cannot check a schema, it logs one warning that names the Connection and the tool, and calls to the tool go to the Policy unchecked. That happens when a schema is malformed, points to a `$ref` Odin cannot resolve or that names a part it leaves to the server, or declares another draft.

A tool is left out, with a warning that names it, when its full name is not 1 to 64 letters, digits, underscores or hyphens, or when another tool, one Odin defines included, already has that name.

**Tool class.** A tool's Tool class comes from the Connection's `tools` object and from nothing else. What a server says about its own tools, such as a read-only hint, is ignored, because the server is not trusted to say how risky its tools are. A tool that `tools` does not name is `consequential`. So with the default rows, the owner's call to an unclassified tool goes to the Judge, and any other Principal's call asks. Classify the tools you trust: under the default rows, a `read` tool runs unasked for every Principal, and a `reversible-scoped` one runs unasked for the owner.

**The Judge.** The Judge is sent a Connection tool's full name and its Tool class, and no description, because the server wrote the description ([thread-store.md](thread-store.md#the-judge)).

**Approvals.** Odin writes a Connection tool's Approval, since the server cannot be trusted to: the request names the Connection, the tool and each argument, as in “Let mimir run create_task with title “Plan the week”, parent “ODIN-17”?”, with the buttons “Run it” and “Don’t run it”. An argument shows its name and its value, text as it is and any other value as compact JSON, and the name and the value are each cleaned, cut and isolated as every argument a model chose is ([thread-store.md](thread-store.md#waiting-for-the-owner)), so neither a name the server chose nor a value the model chose can disguise the sentence. A call shows at most six arguments, then the number of the rest, as in “and 2 more arguments”. A call with no arguments reads “with no arguments”. When the request does not show every name and value exactly as it is, the slip asks a short question instead, such as “Let mimir run create_task?”, above the call's [complete arguments](thread-store.md#waiting-for-the-owner).

**Results.** The model is sent the text of the result the server returns, its text parts joined by blank lines. A result with no text part and structured content is sent as that structured content's JSON. An image, audio or embedded resource part is named in place of its contents, such as `[image: image/png]`. A result longer than 100,000 characters is cut there, with a line that says how much was left out. A result the server marks as an error is recorded as a failed call, with its text as the reason the model reads. A server that asks for the owner's input during a call gets an error, and the call usually fails with the reason the MCP client gives.

### Versions and reports

A Connection tool can tell Odin two things through MCP's `_meta` fields. Both are optional; a tool that says neither works as before.

| Where              | Key                     | Meaning                                                                                                                                                                                                                                 |
| ------------------ | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The tool's listing | `odin/version`          | The version of what the tool does, as non-empty text. A tool that lists one promises to enforce it: only such a tool can carry a Schedule's advance approval.                                                                           |
| A call's request   | `odin/expected-version` | Sent only for a Schedule's fixed call under its advance approval: the version the approval names. The tool must refuse the call, before it acts, when its own version differs, and answer with an error result.                         |
| A call's result    | `odin/report`           | `nothing` when the result has nothing to report. In a Schedule that reports findings and failures only, a successful direct report with this indication is kept private. Any other value, a missing one or an error result is reported. |

Odin checks the listed version before it invokes an approved call, so a tool whose listed version changed needs a fresh approval. The tool's own check at the moment it runs covers a change between the listing and the call. A script-backed tool is the usual way to make a repeatable action exact: it checks its conditions, acts within the bounds its arguments name, and can do nothing.

Schedules are not configuration. The Thread store keeps every Schedule from the moment it is created ([thread-store.md](thread-store.md#schedules)), and no field of this file defines one. A Schedule can be granted the tools of the Connections the Agent names, one tool at a time.

### Starting and failing

Odin starts a Connection the first time something needs its tools, and keeps it open for later Runs. That is usually a Run of the Agent. The Policy and Schedules pages and `list_schedules` need them too. Each time a Run starts or continues, Odin lists the tools of each Connection the Agent names again, so a tool the server adds or removes reaches the next Run, and the Run offers that set for every Model call until it ends or waits. The [Context](thread-store.md#model-calls-and-contexts) of each of the Run's Model calls records the tools that call was offered.

A Connection that cannot start, cannot list its tools, needs a `headers` variable that is not set or is empty, or does not answer within 10 seconds is left out of that Run, with a warning in the server's log that names it and says why. The Agent's other tools still work. Odin starts a Connection that failed again when the next Run starts or continues; one that cannot list its tools is closed first. A start that has not answered within 10 seconds keeps going: a later Run waits for the same start, and uses the Connection once it has answered. A Connection that closes, such as a child process that exits, is started again the same way.

A call to a Connection that has closed fails, with a reason the model can read. So does a call decided before the Run waited or a restart cut it off, such as an approved call, when its Connection is left out of the Run as it continues: it keeps its decision and never runs late. A call that does not return within 60 seconds fails the same way. A stop interrupts a running call, as it does any tool. A restart that cuts off a call follows the rules for every tool ([thread-store.md](thread-store.md#the-tool-loop)): a `read` runs again, and any other call is recorded as cut off and never runs twice.

### A Connection the server cannot read

A `connections` value that is not an array is unreadable as a whole, and the Agent gets no Connections. An entry is unreadable when it is not an object, has a field this reference does not list, has a `name` that breaks the rule above or repeats an earlier one, has neither or both of `stdio` and `http`, or has a field of the wrong type. A `tools` entry whose value is not a Tool class leaves that tool `consequential`. A name in `agent.connections` that no readable Connection has is ignored.

None of these fails the file. The server logs a warning for each when it opens the Thread store, naming the entry by its place in the array, counted from 1, and by its `name` when it has a readable one, and saying what is wrong, for example:

```text
Connection 2, “tracker”, cannot be read: it has both stdio and http. Name one. The Agent runs without it until it is fixed.
```

Fix the file and restart the server to bring the Connection back.

## Odin's MCP server

Odin can serve some of its own tools to [Callers](glossary.md#reach): projects on other machines, or on this one, whose coding sessions connect to Odin as MCP clients. A Caller lists and calls tools over Streamable HTTP at `/mcp` on the server's origin, with the key it got by [pairing](#pair-a-caller). The endpoint is off until the optional top-level `mcp` object names the tools to serve:

```json
{
  "mcp": { "tools": ["search_history", "list_threads", "read_thread"] }
}
```

The list is the most any Caller can be granted. Each Caller gets only the tools you tick for it when you approve its pairing. Add `send_request` to the list to let Callers send [Requests](#requests).

**A Caller's key opens `/mcp` alone.** The chat app and its API need [your login](#the-owners-login), so a Caller's machine cannot read them or approve its own pairing. Without a password, as on your own host, nothing separates the two.

| Field   | Value                                                                                              |
| ------- | -------------------------------------------------------------------------------------------------- |
| `tools` | Required. The names of the tools to serve, from the list below. A name given twice is served once. |

Besides `send_request`, only Odin's own `read` tools can be served, and each reads the hosted Agent's data alone:

| Tools                                                 | What they return                                                                                                                                                                                                                                                                                                                      |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search_history`, `list_threads`, `read_thread`       | [Thread history](thread-store.md#history-search): titles, Topics, messages, replies, delivered reports, and the names and outcomes of tool calls, in every Thread.                                                                                                                                                                    |
| `list_schedules`, `schedule_history`                  | The Agent's [Schedules](thread-store.md#schedules), the Connection tools they could be granted, and their [private execution history](thread-store.md#private-execution-history). That history holds the arguments and results of tool calls, including calls to Connections, with Judge verdicts, Approvals and the Agent's replies. |
| `read_brief`                                          | The [Agent briefs](memory.md#agent-briefs).                                                                                                                                                                                                                                                                                           |
| `search_memory`, `read_memory`, `read_memory_profile` | Shared memory, with the Markdown provider.                                                                                                                                                                                                                                                                                            |
| `hindsight_recall`, `hindsight_reflect`               | Shared memory, with the Hindsight provider.                                                                                                                                                                                                                                                                                           |

Each tool keeps the name, description, input and result it has for the Agent. Any other tool that changes something, a Connection's tool and `read_attachment`, which reads only the Thread that calls it, cannot be served.

### Pair a Caller

One Caller is one project on one machine, such as `mimir on asgard`. Pair it once, and every session in that project uses the same key. Pairing is on while Odin serves at least one tool.

1. In the project, start pairing with the name you want the Caller to have:

   ```sh
   curl -sS https://odin.example/mcp/pair \
     -H 'content-type: application/json' -d '{ "name": "mimir on asgard" }'
   ```

   ```json
   {
     "code": "K7QM-4XTD",
     "secret": "…",
     "expiresAt": "2026-12-23T16:20:00.000Z"
   }
   ```

2. In Odin's Settings, open the Callers section and find the request that shows the same code. Correct the name if you need to, choose whether this Caller may send [Requests](#requests), tick the tools it may use, and approve it. Nothing starts ticked for a new Caller, and you must tick Requests or at least one tool. If you did not start a request, decline it. Odin sends no notification for a request, because the session that shows the code is already in front of you.
3. In the project, collect the key with the secret from step 1. Ask again every few seconds while the answer is 202:

   ```sh
   curl -sS https://odin.example/mcp/pair/key \
     -H 'content-type: application/json' -d '{ "secret": "…" }'
   ```

   ```json
   { "name": "mimir on asgard", "key": "odin_…" }
   ```

4. Store the key where the project's MCP client reads it, and never commit it. For Claude Code, the default `local` scope keeps the server and its header private to you in that project:

   ```sh
   claude mcp add --transport http odin https://odin.example/mcp \
     --header "Authorization: Bearer $ODIN_CALLER_KEY"
   ```

   Codex reads the key from an environment variable that you set in that project:

   ```sh
   codex mcp add odin --url https://odin.example/mcp --bearer-token-env-var ODIN_CALLER_KEY
   ```

**The code** is for matching what the session shows with what Odin shows. You have 10 minutes to approve it, and it works for one pairing. **The secret** collects the key, so keep it in the session that started pairing.

**The key** is handed out once, within 10 minutes of your approval. Odin stores only its SHA-256 hash, so it cannot show the key again. If the session loses the key, or never collects it, pair again under the same name.

**The name** is how Policy rules and records know the Caller, so it cannot change after you approve it. A name is one line of 1 to 80 characters, with no invisible characters and no space at either end. Names are compared exactly, letter case included.

**Pairing again under a name that exists** gives the same Caller a new key. The old key stops working when you approve. The Caller keeps its Policy rules and its record of calls. The approval page says that it replaces a Caller's key and starts from the tools that Caller has.

Pairing requests and uncollected keys are kept in memory, so a restart of the server drops them. At most 10 pairing requests can wait at once.

| Request              | Body                 | Answer                                                                                                                                                                                                                     |
| -------------------- | -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /mcp/pair`     | `{ "name": <name> }` | 201 with `code`, `secret` and `expiresAt`. 400 for a name it cannot take. 429 when 10 requests wait.                                                                                                                       |
| `POST /mcp/pair/key` | `{ "secret": … }`    | 202 while the request waits for you. 200 with `name` and `key`, once. 403 when you declined it. 410 when the secret collects nothing: time ran out, the key was collected, the server restarted, or it was never a secret. |

A 202 has a `status` sentence, and each refusal has an `error` sentence that says why. With no tool to serve, both paths answer 404.

### Change or revoke a Caller

The Callers section in Settings lists every Caller you have paired. A change to its tools and a revocation both apply from its next direct call. A call that already started finishes.

- **Requests and tools.** A Caller may send Requests, has at least one tool, or both. To take everything away, revoke its key.
- **Revoke.** The key stops working. The Caller's name, tools, Policy rules and record of calls stay, and pairing again under its name brings it back.

A tool that you remove from the `mcp` section is served to no Caller. A Caller that was granted the tool gets it back if you list it again.

### How a call is decided

Every request to `/mcp` needs `Authorization: Bearer <key>` with the key of a paired Caller. Any other request gets 401 before Odin reads it, a request to list tools included.

A Caller lists only the tools that it was granted and that Odin serves. A call to any other name fails as an unknown tool, and Odin neither decides nor records it.

The [Policy](#the-policy) decides each direct call when it arrives, under the table in force, so a saved rule applies to the next call. A [Request](#requests) is not a direct call. The Principal is the Caller by its name: rules for that name, for `caller` and for any Principal match it. With no matching rule, the default rows allow a `read`. A grant never overrides the Policy: a rule can still refuse a tool that you granted.

Only `allow` runs the call. A direct call belongs to no Run, so nothing can wait for the Judge or for the owner's Approval: `review`, `ask` and `deny` all refuse it, and the Caller gets an error result that names the outcome. A tool the Policy refuses stays in the list the Caller sees.

The Thread store records every decided call with its arguments and its result ([thread-store.md](thread-store.md#direct-calls)). The server's log gets a line for each, with the Caller, the tool, the outcome, the rule that gave it and whether an unreadable rule raised it to `ask`. The log never holds a key, a code, a secret, or a call's arguments or result.

### Requests

A Request asks the Agent to do some work and send back a reply. A Caller with the `send_request` grant can call two tools. The one grant covers both, and `read_reply` cannot be named in the `mcp` section.

**What the grant opens up.** The Agent answers a Request with everything it can normally read: every Thread, shared memory, the briefs and its Connections. The tools you tick for a Caller limit its direct calls, not what the Agent may read for it. In Settings the grant has its own checkbox, which "Select all" leaves alone.

| Tool           | Input                                                                                                    | Result                                                |
| -------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `send_request` | `text`, up to 32,000 characters, and optionally `continues`, the id of an earlier Request of this Caller | The new Request's id and its state                    |
| `read_reply`   | Optionally `request`, an id, and `waitSeconds`, a whole number from 0 to 45 (45 when left out)           | The Request's state, with the reply once there is one |

`send_request` answers as soon as the work is recorded and does not wait for the reply. A Request opens a new Thread, or goes on in the Thread of the one it `continues`. `read_reply` with no `request` lists the Caller's ten newest Requests, each with its id, the start of its text and its state, for a session that lost an id.

Each result is JSON text with the `request`, its `state` and a `note` that says what to do next. A state is `working`, `waiting-for-owner`, `replied`, `failed` or `stopped`, and `replied` adds the `reply` ([thread-store.md](thread-store.md#reading-a-reply)). Claude Code gives up on a tool call after 60 seconds by default, so a wait never lasts longer than 45. Call again for longer work.

**What the Agent may do.** The [Policy](#the-policy) decides every tool call the Agent makes for a Request, with the Caller as the Principal. With the default rows a read runs and everything else asks you. A rule for the Caller, or for `caller`, loosens or tightens that. Unlike a direct call, a Request's Run can wait for the Judge and for you. The Policy does not decide `send_request` or `read_reply` themselves: the grant does.

**Limits.** A Caller can have three unfinished Requests. A refusal names the ones that are unfinished. Run again is yours, so the limit never refuses it, but a Request that is running again is unfinished until it ends. A Request cannot join a Thread that is working or waiting for you.

**Taking it away.** Revoking a Caller's key, or its `send_request` grant, stops new Requests and collecting replies. Work that already started goes on, and you can stop it in its Thread.

### Names the server cannot serve

The server reads the section when it opens the Thread store, and an edit takes effect at the next restart. A name that is not in the list above, or whose memory provider is not the one in use, logs a warning and is left out:

```text
The mcp section names the tool rename_thread, which Odin cannot serve to Callers, so it is left out. docs/configuration.md lists the tools it can serve.
```

An `mcp` value that is not an object with a `tools` list of names, or that has another field, logs a warning and serves nothing. Neither fails the file. With no section, or no tool left to serve, `/mcp` and the pairing paths answer 404.

## Chat themes

Choose a theme the first time you open chat in each browser. Fjord and Linden are light. Iris and Ember are dark. The choice stays in effect when the device changes appearance. Open **Settings → Theme** to switch themes or change the highlight for just one theme.

Choose a color or enter `#` and six hex digits. The preview keeps the last readable highlight if the new value has too little contrast. **Discard** undoes the edit. To remove a saved override, choose **Reset to default**, then **Save** for the current theme or **Use {theme}** to switch to the theme you edited.

Chat and the offline Retry page use the same preference in this site's local storage. Clearing site data removes the choice and overrides. If the browser prevents saving, chat reports it and uses the choice for the current page. The installed app's icon stays fixed. A browser may show its own launch screen before the page loads.

Older configuration files can keep `agent.color` as a string. Odin ignores it and the color in earlier Identity records. Neither sets a theme or a highlight.

## The Agent's identity

Set the Agent's name and optional avatar in the file before setup. Edit them in **Settings → Identity** after setup.

`agent.avatar` is one of two things:

- **A URL** that starts with `http://` or `https://`, in any letter case. The browser loads the image from that address, so the image's host must be reachable wherever the chat page is open.
- **A file path.** A relative path resolves against the server's working directory, like `store.file`. The file's extension, in any letter case, must be `.svg`, `.png`, `.webp`, `.jpg`, or `.jpeg`. The server takes the image type from the extension and does not inspect the file's content, so a file whose content does not match its extension shows as a broken image. The server serves the file at `/api/agent/avatar`.

Without an avatar the chat page shows the first letter of the Agent's name on the theme highlight. A malformed HTTP or HTTPS URL, an unreadable file or an unsupported extension logs a warning and falls back to the initial. An avatar value of the wrong type fails configuration.

A configured avatar path remains a reference to a server file. Keep it available across restarts. **Change image** previews an image from the device. Saving stores the uploaded image in the Identity section. Use PNG, JPEG or WebP up to 1 MiB. The browser cannot set a server file path. A refused edit keeps the existing identity.

## Status phrases

The optional `agent.phrases` object supplies the initial lists. Each key holds an array of plain strings. The dots in the waiting keys are part of the key.

```json
{
  "thinking": ["Thinking…", "Looking into it…"],
  "replying": ["Replying…"],
  "waiting": ["Waiting for you"],
  "waiting.approval": ["Waiting for approval"],
  "waiting.question": [],
  "waiting.secret": []
}
```

Chat picks one phrase at random when the Agent enters a state. The header and pinned bar share that choice until the state changes. A missing or empty specific waiting list uses `waiting`. Empty thinking, replying and general waiting lists use “Thinking…”, “Replying…” and “Waiting for you” respectively. Settings shows a warning for these fallbacks. Waiting lists can be edited before chat supports the corresponding slips.

A phrase can have up to 30 characters, counting a grapheme such as a joined emoji as one. Setup drops overlong entries with a warning. Settings refuses to save overlong phrases. Blank entries do not count as phrases.

## Model selection

`provider` selects the kind of model access. Its only value is `openai-compatible`.

### `openai-compatible`

An endpoint that serves the OpenAI Chat Completions API (`{baseURL}/chat/completions`). One kind covers both a gateway and a direct provider key:

- **A gateway** such as CLIProxyAPI: `baseURL` is the gateway's address up to and including its API version path, such as `http://gateway.example:8317/v1`. The key is a client key that the gateway issued, and the gateway's model access profile for that key must grant the model named in `model`.
- **A direct provider key**: `baseURL` is the provider's OpenAI-compatible endpoint, such as `https://api.openai.com/v1` or `https://api.anthropic.com/v1`.

| Field       | Type                  | Meaning                                                                     |
| ----------- | --------------------- | --------------------------------------------------------------------------- |
| `provider`  | `"openai-compatible"` | Selects this kind.                                                          |
| `baseURL`   | http or https URL     | The endpoint's base address, up to and including the API version path.      |
| `model`     | non-empty text        | The model identifier the endpoint expects.                                  |
| `apiKeyEnv` | variable name         | The name of the environment variable that holds the API key. Never the key. |

A variable name is letters, digits, and underscores, and does not start with a digit. A value with any other character, such as a pasted key, fails validation, and the error does not repeat it.

The variable named by `apiKeyEnv` must be set, and not empty, in the server's environment.

### Provider menu

The endpoint and key variable in `agent.model` define the provider called `Default`. Existing files work unchanged. Add other providers with a top-level `providers` array, then restart the server. Each entry needs a unique nonempty name other than `Default`. For example, add this field alongside `agent` to offer a gateway.

```json
{
  "providers": [
    {
      "name": "Fleet gateway",
      "baseURL": "https://gateway.example/v1",
      "apiKeyEnv": "GATEWAY_MODEL_KEY"
    }
  ]
}
```

The Model section offers Provider and Model menus. For each provider Odin reads `GET {baseURL}/models` with the configured bearer key and expects a JSON object with a `data` array of objects with string `id` fields. Save repeats the check and requires an exact match. No test prompt is sent. The last check time refers to a successful save. A model listed by a provider can still fail when a Run calls it.

If a provider cannot list models, check the server's provider configuration and key or select another provider. An unavailable list, invalid choice or missing key leaves the saved choice and draft intact. The initial model can run without a list check. If a saved provider disappears, restore the same provider name on the server and restart, or use Settings to select an available one. Odin never silently switches providers.

## Notifications

When a Run waits for the owner's Approval, Odin can tell the owner on their phone. The optional top-level `notification` object names the channel. Its first and only channel is [ntfy](https://ntfy.sh), on its public server or a self-hosted one.

```json
{
  "notification": {
    "ntfy": {
      "url": "https://ntfy.example.com",
      "topic": "odin-approvals",
      "tokenEnv": "ODIN_NTFY_TOKEN"
    }
  }
}
```

| Field                        | Type | Meaning                                                                                                                                                                                                       |
| ---------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `notification.ntfy.url`      | text | The ntfy server's http or https URL, with no user name, password, query or fragment. Odin publishes to it with ntfy's JSON form. Put an access token in the variable that `tokenEnv` names, never in the URL. |
| `notification.ntfy.topic`    | text | The topic to publish to: 1 to 64 letters, digits, hyphens and underscores. Subscribe to it in the ntfy app.                                                                                                   |
| `notification.ntfy.tokenEnv` | text | Optional. The name of the environment variable that holds an ntfy access token, for a server or topic that needs one. Never the token itself.                                                                 |

Odin sends one notification for each Approval, from the server, when the Approval is recorded. Odin writes every word of it:

- **The title** says the Agent needs your approval, by the Agent's name: "Odin needs your approval".
- **The body** starts with the Thread's title or, for a scheduled execution, the Schedule's name. For a Caller's [Request](#requests), a line before the title says who asked: "norn on asgard asked for this.", with the name set apart as isolated text, because the title can be the Caller's own words. The next line gives the Approval's request, such as "Move this Thread to Fleet?", cut as the request is: the notification never carries a call's complete arguments. The title is set apart as isolated text as a whole. In the request sentence, each argument the model chose is set apart as isolated text, and the words Odin wrote around them are not, so text the model chose cannot disguise the sentence (see [the Thread store](thread-store.md#waiting-for-the-owner)).
- **The link** opens the Approval slip in the Thread. For a scheduled execution, it opens the run page under Schedules instead. Odin builds it from the public address in `ODIN_ORIGIN` (see [Phone access](#phone-access)). With no `ODIN_ORIGIN`, the notification has no link.

Sending never holds up a Run. A send that fails, that ntfy refuses or that takes longer than 10 seconds logs a warning that names the Approval, the ntfy server by its origin alone, and the reason, and changes nothing else: the Run still waits for the owner, who can answer in the chat page. A `tokenEnv` whose variable is not set logs the same warning and sends nothing. With no `notification` section, Odin sends nothing and logs nothing.

A `notification` section the server cannot read does not fail the file, because notifications are not core. When the server opens its Thread store, it logs one warning that names each field at fault and what to fix, and it sends no notifications until the section is fixed and the server restarts. The rest of the file loads and Runs work. A URL with a user name, a password, a query or a fragment is such a field: ntfy's `?auth=` query and a password in the URL would otherwise reach the log with each failed send.

## Errors

The server reads the file when it opens the Thread store for [recovery at boot](thread-store.md#recovery-at-boot), as its server entry loads, or else the first time a request needs it. Under the development server and under `vp preview`, the entry loads at the first request of any kind. The server keeps that configuration until it restarts. A file that cannot be read when the entry loads is logged, and the server keeps running. When the first requests overlap, the first successful read is the one kept. Server configuration changes take effect at the next restart. The stored Agent settings and the stored Policy remain in effect. The server reads the key variable when each Run starts.

A request that cannot read the configuration fails, and a Run does not start. With no password set, the request's error says what to fix. With one, [only the log does](#the-owners-login). Until the server has read the file successfully, each request reads it again, so fixing one of these takes effect at the next request:

- **No file at the path.** The error names the path, `ODIN_CONFIG`, and the example file.
- **The file is not valid JSON, or a field outside the exceptions below is missing, misspelled, or of the wrong type.** The error names the path and each field at fault.
- **The Judge's selection names a provider that is not configured.** The error names the path, the provider and the configured providers.

An unreadable [Compaction](#compaction) section logs a warning and uses defaults. An unreadable [memory](#memory) section logs a warning and disables only the memory provider. Requests can still start Runs. An invalid avatar URL or file does not fail a request. It logs a warning and falls back, as [The Agent's identity](#the-agents-identity) describes. An unreadable rule in the stored Policy table, which only the file can bring in when it sets the table up, does not fail a request either: it logs a warning when the server opens its Thread store, and the server asks before every call that is not denied, except reads in the owner's chats and Schedules, and refuses direct calls, as [The Policy](#the-policy) describes. Nor does a `notification` section the server cannot read: it logs a warning when the server opens its Thread store, and Odin sends no notifications, as [Notifications](#notifications) describes. Nor does a Connection that cannot be read or started: it logs a warning, and the Agent runs without its tools, as [Connections](#connections) describes. Nor does an `mcp` section that cannot be read, or a name in it that Odin cannot serve: it logs a warning when the server opens its Thread store, and Odin serves nothing or leaves that tool out, as [Odin's MCP server](#odins-mcp-server) describes.

A Run also does not start when the key variable is not set or is empty, and the error names the variable. The file has already been read successfully by then, so fixing this one takes a restart: set the variable in the server's environment, or change `apiKeyEnv` in the file, then restart the server.
