# Configuration

Environment variables configure the built server’s listener and expected origin. The Odin server initializes its Agent from a JSON configuration file. The file holds no secrets: it names the environment variable that holds each secret.

## Serving the built app

After building, run `pnpm --filter @odin/odin start` from the repository root. This runs one Node process in `apps/odin`. It serves the built client and TanStack Start handler through `srvx`. It opens the Thread store at startup for [recovery](thread-store.md#recovery-at-boot), even when no browser connects. Run only one process per store, including development and preview servers.

The built server reads these environment variables at startup. They are independent of the Agent configuration file.

| Variable      | Default                           | Accepted values                                                                                                                                                          |
| ------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ODIN_BIND`   | `127.0.0.1`                       | IPv4 loopback `127.0.0.1` or IPv6 loopback `::1`.                                                                                                                        |
| `ODIN_PORT`   | `3000`                            | A decimal port from 1 to 65535.                                                                                                                                          |
| `ODIN_ORIGIN` | Local HTTP origin of the listener | The HTTPS origin on the tailnet, such as `https://odin.example.ts.net`. An optional port and trailing slash are allowed. Omit credentials, paths, queries and fragments. |

Unset variables take the defaults. Invalid or empty settings fail startup with the variable name. Odin validates all three settings and binds the listener before loading the server entry. A validation or bind failure leaves the Thread store untouched. If the port is busy, stop the other listener or choose another port. The server never selects a different port on its own.

### Phone access

Odin has no sign-in. Keep the host trusted and restrict access to the owner at a tailnet-only HTTPS proxy on the same host. Give Odin a dedicated origin. Forward the entire site to the loopback listener over HTTP, preserve the original Host header and stream responses without buffering. Set `ODIN_ORIGIN` to the address the phone opens. The proxy handles certificates and access control. Setting the origin alone does not publish Odin or verify tailnet membership.

The listener accepts only the expected Host (including a non-default port) and rejects a supplied Origin that differs from the expected origin. Without `ODIN_ORIGIN`, use the literal loopback address, such as `http://[::1]:3000` for IPv6. These checks apply to the built server. Use separate origins for development and the installed app.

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

| Field                | Type            | Meaning                                                                                                        |
| -------------------- | --------------- | -------------------------------------------------------------------------------------------------------------- |
| `agent.name`         | non-empty text  | Initial display name and permanent Agent id at setup.                                                          |
| `agent.instructions` | non-empty text  | The Agent's instructions. Each Run sends them as the system prompt.                                            |
| `agent.model`        | model selection | The model that the Agent's Runs call, and how the Odin server reaches it.                                      |
| `agent.avatar`       | text            | Optional. The Agent's avatar image, as a file path or a URL. See [The Agent's identity](#the-agents-identity). |
| `agent.color`        | text            | Legacy. Accepted for existing files and ignored. See [Chat themes](#chat-themes).                              |
| `agent.phrases`      | object          | Optional initial [status phrases](#status-phrases).                                                            |
| `providers`          | array           | Optional extra [model providers](#provider-menu).                                                              |
| `store`              | object          | Optional. Where the Thread store keeps its data.                                                               |
| `store.file`         | non-empty text  | The Thread store's SQLite database file. Defaults to `odin.db`.                                                |
| `policy`             | object          | Optional. The [Policy](#the-policy)'s table: what each Principal may do with each tool.                        |
| `notification`       | object          | Optional. Where Odin sends a [notification](#notifications) when an Approval waits for the owner.              |
| `judge`              | object          | Optional. The [Judge](#the-judge)'s model and timeout.                                                         |

A relative `store.file` resolves against the server's working directory, like `ODIN_CONFIG`. The server creates the file when it does not exist. SQLite also keeps `-wal` and `-shm` files beside it. Git ignores `odin.db` and those files. See [thread-store.md](thread-store.md) for what the store holds.

## Setup and later edits

On first open, including the first upgrade from a version without settings, keep the existing configuration in place. Odin uses the configured name to find the Agent's existing Threads. It saves all four settings sections together in the database. That original name stays the Agent's internal id. Change the display name from **Settings → Identity** as often as needed. A rename keeps every Thread, including any with a Run in progress.

From then on, use the gear in the Thread list. Each section saves independently. A saved change survives restart and takes effect without restarting the server. A running Run keeps its original model and instructions. A new Run, and a Run that continues after a restart, uses the latest saved choices. Another device can edit a different section independently. If it has changed the same section, the server refuses the older edit. Keep a copy of any text you want to reuse, then choose **Discard** to load the current value. Drafts survive navigation within the page and disappear on reload.

Keep the JSON file valid. The server still uses its database path and provider definitions on every boot. Editing the initial name, instructions, model id, avatar or phrases in that file no longer changes saved sections. Pointing at a new database starts a separate setup. See [ADR-0007](decisions/0007-agent-settings.md).

The Odin server rejects a field that is not in this reference, so a misspelled field fails instead of being ignored. The `policy` and `notification` sections are the exceptions: a rule the server cannot read warns and never fails the file (see [The Policy](#the-policy)), and a `notification` section it cannot read warns and sends nothing (see [Notifications](#notifications)).

## The Policy

The Policy decides every tool call before it starts ([ADR-0003](decisions/0003-policy-decides-permissions.md)). It gives each call one of four outcomes:

| Outcome  | What happens                                                                                                                                                                                 |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `allow`  | The call runs, unless the tool's own check raises it to an ask (below).                                                                                                                      |
| `review` | A [Judge](#the-judge) reads the call, and lets it run or raises it to an ask, which waits for the owner's Approval as `ask` does. A call the tool's own check raises asks without the Judge. |
| `ask`    | The Run waits for the owner's Approval. An approved call runs as approved; a declined call does not run, and the model is told the owner declined it.                                        |
| `deny`   | The call does not run, and the model is told that the Policy denies it.                                                                                                                      |

The Policy reads only who is behind the Run (its Principal), the tool and its Tool class, and the Workspace. It never reads a request, a tool call's arguments or a reply, so nothing the model writes can lower an outcome. A tool Odin defines may also carry its own check, which can only raise a call to an ask, and a review it raises skips the Judge: `rename_thread` and `move_thread` ask before they change a title or a Topic the owner set ([thread-store.md](thread-store.md#the-owners-choices)).

### The table

The optional top-level `policy` object holds a `rules` list. Each rule matches calls on three columns and gives an outcome. A column the rule leaves out matches anything.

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
| `workspace` | Optional. The name of a Workspace. Until Workspaces exist, a rule matches every Workspace, whatever it names here.                                                                                                       |
| `outcome`   | Required. `allow`, `review`, `ask` or `deny`.                                                                                                                                                                            |

The owner in chat is the Principal `owner`. Callers, Schedules and Triggers do not start Runs yet; rules can name them ahead of time.

### Which rule decides

Among the rules that match a call:

1. On each column, a name is more specific than a kind or a Tool class, and a kind or a Tool class is more specific than leaving the column out. Until Workspaces exist, the `workspace` column counts the same for every rule.
2. A rule outranks another only when it is at least as specific on every column and more specific on at least one. For example, `{ "principal": { "caller": "ci" }, "tool": "delete_prod" }` outranks both `{ "principal": "caller", "tool": "delete_prod" }` and `{ "principal": { "caller": "ci" }, "toolClass": "consequential" }`.
3. The rules that no other matching rule outranks tie, and a tie takes the strictest outcome, in the order `deny`, `ask`, `review`, `allow`. So `{ "principal": "caller", "tool": "delete_prod", "outcome": "deny" }` and `{ "principal": { "caller": "ci" }, "toolClass": "consequential", "outcome": "allow" }` tie for the Caller `ci` calling `delete_prod`, and the call is denied.

Any rule in the file that matches a call outranks every default row. The default rows decide only when no rule in the file matches:

| Principal           | `read` | `reversible-scoped` | `consequential` |
| ------------------- | ------ | ------------------- | --------------- |
| `owner`             | allow  | allow               | review          |
| Any other Principal | allow  | ask                 | ask             |

A file with no `policy` section uses the default rows alone.

### A rule the server cannot read

A rule is unreadable when it is not an object, has a field the table above does not list, names a Principal, a Tool class or an outcome the server does not know, names a tool or a Workspace with something other than non-empty text, names both a tool and a Tool class, or has no outcome. A `policy` value that is not an object, whose `rules` is anything but a list, or that has a field other than `rules`, makes the whole section unreadable. `rules` is optional: a `policy` object without it has no rules, and the default rows decide every call.

An unreadable rule never fails the file. The server logs a warning at start that names the rule by its place in the list, counted from 1, and says what is wrong with it, for example:

```text
The policy’s rule 2 cannot be read: it names the Tool class "destructive", which is not read, reversible-scoped or consequential. The other rules still apply, and until the rule is fixed every tool call other than a read asks the owner first unless a rule denies it.
```

While any rule is unreadable, the readable rules and the default rows still decide each call, with one change: when the outcome for a call whose tool is not a `read` is `allow` or `review`, it becomes `ask`. A `deny` stays `deny`, and a read keeps its outcome. The unreadable rule might have denied or asked about anything, so no call other than a read that it could have covered runs unasked. A read keeps its outcome, so a rule that was meant to deny a read and cannot be read leaves that read allowed until it is fixed. Fix the rule and restart the server to lift this.

The server reads the table when it starts and keeps it until it restarts. It records the table in the Thread store whenever the table differs from the last one recorded, and each tool call's record names the table, the rule and the outcome that decided it. See [The Policy's records](thread-store.md#the-policys-records).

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
- **The body** is the Thread's title, then on the next line the Approval's request sentence, such as "Move this Thread to Fleet?". The title is set apart as isolated text as a whole. In the request sentence, each argument the model chose is set apart as isolated text, and the words Odin wrote around them are not, so text the model chose cannot disguise the sentence (see [the Thread store](thread-store.md#waiting-for-the-owner)).
- **The link** opens the Thread in the chat page, where the slip waits. Odin builds it from the public address in `ODIN_ORIGIN` (see [Phone access](#phone-access)). With no `ODIN_ORIGIN`, the notification has no link.

Sending never holds up a Run. A send that fails, that ntfy refuses or that takes longer than 10 seconds logs a warning that names the Approval, the ntfy server by its origin alone, and the reason, and changes nothing else: the Run still waits for the owner, who can answer in the chat page. A `tokenEnv` whose variable is not set logs the same warning and sends nothing. With no `notification` section, Odin sends nothing and logs nothing.

A `notification` section the server cannot read does not fail the file, because notifications are not core. When the server opens its Thread store, it logs one warning that names each field at fault and what to fix, and it sends no notifications until the section is fixed and the server restarts. The rest of the file loads and Runs work. A URL with a user name, a password, a query or a fragment is such a field: ntfy's `?auth=` query and a password in the URL would otherwise reach the log with each failed send.

## Errors

The server reads the file when it opens the Thread store for [recovery at boot](thread-store.md#recovery-at-boot), as its server entry loads, or else the first time a request needs it. Under the development server and under `vp preview`, the entry loads at the first request of any kind. The server keeps that configuration until it restarts. A file that cannot be read when the entry loads is logged, and the server keeps running. When the first requests overlap, the first successful read is the one kept. Server configuration changes take effect at the next restart. The stored Agent settings remain in effect. The server reads the key variable when each Run starts.

A request that cannot read the configuration fails, and its error says what to fix; a Run does not start. Until the server has read the file successfully, each request reads it again, so fixing one of these takes effect at the next request:

- **No file at the path.** The error names the path, `ODIN_CONFIG`, and the example file.
- **The file is not valid JSON, or a field is missing, misspelled, or of the wrong type.** The error names the path and each field at fault.
- **The Judge's selection names a provider that is not configured.** The error names the path, the provider and the configured providers.

An invalid avatar URL or file does not fail a request. It logs a warning and falls back, as [The Agent's identity](#the-agents-identity) describes. An unreadable Policy rule does not fail a request either: it logs a warning when the server opens its Thread store, and the server asks before every call other than a read unless a readable rule denies it, as [The Policy](#the-policy) describes. Nor does a `notification` section the server cannot read: it logs a warning when the server opens its Thread store, and Odin sends no notifications, as [Notifications](#notifications) describes.

A Run also does not start when the key variable is not set or is empty, and the error names the variable. The file has already been read successfully by then, so fixing this one takes a restart: set the variable in the server's environment, or change `apiKeyEnv` in the file, then restart the server.
