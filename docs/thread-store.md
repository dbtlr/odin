# The Thread store

The Thread store records Odin's Agents, Topics, Threads, filing, pins, settling, Inputs and Runs. It lives in `@odin/core` and keeps its data in one SQLite database file. The decisions behind it are [ADR-0002](decisions/0002-odin-owns-the-thread-store.md), [ADR-0005](decisions/0005-replayable-event-log.md) and [ADR-0008](decisions/0008-attachment-content.md).

In this document an **event** is a record in the store's log. It is not an Input, and it is not a Trigger's external event. A **message** is an entry in the conversation the model sees. Its role is `user` or `assistant`, which are the model's role names; the Agent's replies have the `assistant` role.

## How a change is made

Every change to the store is a command. The store handles a command in one SQLite transaction:

1. It reads the state that the command needs from the projections. For Receive Input, it also reads which reused attachment content the [content table](#attachment-content) holds.
2. The decider, a pure function, takes that state and the command and returns either a list of events or a rejection. The decider does no I/O and reads no clock. When the command changes nothing, the list is empty.
3. The store appends the events to the log and applies each event to the projections. When the command brings new [attachment content](#attachment-content), the store writes it in the same transaction.

When any step fails, the transaction rolls back and nothing is recorded. After the transaction commits, the store publishes the new events, in log order, to live subscribers.

A rejection is an ordinary result, not a crash. It says which rule the command broke.

## Commands

| Command                  | Events                                                           | Rejected when                                                                                                                                                                                                          |
| ------------------------ | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Configure Agent          | Agent configured, or none                                        | Never. It records nothing when the stored Agent already has the same instructions and model.                                                                                                                           |
| Save Agent section       | Agent section saved                                              | The Agent does not exist, the section revision is stale or the id differs from the hosted Agent.                                                                                                                       |
| Create Topic             | Topic created                                                    | The Agent is unknown, the id is taken, or the name is invalid or taken.                                                                                                                                                |
| Rename Topic             | Topic renamed, or none                                           | The Topic is foreign, missing or stale, or the name is invalid or taken.                                                                                                                                               |
| Remove Topic             | Topic removed                                                    | The Topic is foreign, missing or stale.                                                                                                                                                                                |
| Move Thread              | Thread moved, or none                                            | The Thread or destination is foreign or missing, or the source changed.                                                                                                                                                |
| Set Thread pin           | Thread pin set, or none                                          | The Thread is foreign or missing.                                                                                                                                                                                      |
| Settle Thread            | Thread settled, or none                                          | The Thread is foreign or missing, or it has a Run that is `running`. A Thread that is already settled records nothing.                                                                                                 |
| Return Thread            | Thread returned, or none                                         | The Thread is foreign or missing. A Thread that is not settled records nothing.                                                                                                                                        |
| Open Thread              | Thread opened, optionally followed by Thread moved, or none      | The Agent is unknown, the Thread belongs to a different Agent, or a requested initial Topic is foreign, missing or supplied for an existing Thread. An ordinary reopen for the same Agent records nothing.             |
| Receive Input            | Input received, followed by Thread returned for a settled Thread | The Thread does not exist, an Input with the same id exists, or the Input reuses an attachment whose content the store does not hold.                                                                                  |
| Start Run                | Run started                                                      | The Thread or the Input does not exist, the Input belongs to another Thread, the Input already started a Run, a Run with the same id exists, the Thread already has a Run that is `running`, or the Thread is settled. |
| Record assistant message | Assistant message recorded                                       | The Run does not exist, or it has ended.                                                                                                                                                                               |
| Complete Run             | Run completed                                                    | The Run does not exist, or it has ended.                                                                                                                                                                               |
| Stop Run                 | Run stopped                                                      | The Run does not exist, or it has ended.                                                                                                                                                                               |
| Fail Run                 | Run failed                                                       | The Run does not exist, or it has ended.                                                                                                                                                                               |
| Recover Run              | Run failed, then Run started for the retry, or Run failed alone  | The Run does not exist, it has ended, or a Run with the retry's id exists.                                                                                                                                             |

Record assistant message, Complete Run, Stop Run, Fail Run, and Recover Run name only the Run, and their events go to the Run's own Thread. Recover Run also names the id for a retry. It fails the Run because the Odin server stopped before the Run was settled, then starts the retry, a new Run for the same Input. When the Run was itself a retry, which means its Input already has another Run, Recover Run records Run failed alone and starts no retry. [Recovery at boot](#recovery-at-boot) is the only sender of Recover Run. An Agent's permanent key is the name used at setup ([ADR-0007](decisions/0007-agent-settings.md)). Stop Run also names the Principal who stopped the Run. A Run is `running` from Run started until Run completed, Run stopped, or Run failed ends it, and its status is then `completed`, `stopped`, or `failed`. A Thread has at most one `running` Run; a queue for Inputs that arrive while a Run is `running` is later work.

## Events

Each event belongs to one stream: an Agent's events to `agent:<id>`, and a Thread's events, including those of its Inputs and Runs, to `thread:<id>`.

| Event (type, version)         | Stream | Payload                                                                                                                                                        |
| ----------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AgentConfigured`, 1          | Agent  | The permanent key in the name field, instructions and resolved model selection.                                                                                |
| `AgentSectionSaved`, 1        | Agent  | The stable Agent id and a complete section. Identity includes the old color.                                                                                   |
| `AgentSectionSaved`, 2        | Agent  | The same sections with color removed from Identity.                                                                                                            |
| `TopicCreated`, 1             | Agent  | Permanent Agent id, Topic id and name.                                                                                                                         |
| `TopicRenamed`, 1             | Agent  | Permanent Agent id, Topic id and replacement name.                                                                                                             |
| `TopicRemoved`, 1             | Agent  | Permanent Agent id and Topic id. Returns all current members to Unfiled.                                                                                       |
| `ThreadMoved`, 1              | Thread | Thread id and destination Topic id, or null for Unfiled.                                                                                                       |
| `ThreadPinSet`, 1             | Thread | Thread id and pinned boolean.                                                                                                                                  |
| `ThreadSettled`, 1            | Thread | Thread id. The envelope's time is when the Thread settled.                                                                                                     |
| `ThreadReturned`, 1           | Thread | Thread id.                                                                                                                                                     |
| `ThreadOpened`, 1             | Thread | The Thread's id and its Agent's permanent key.                                                                                                                 |
| `InputReceived`, 1            | Thread | The Thread's id, the Input's id, its kind (`chat`), its Principal (`owner`), and its text.                                                                     |
| `InputReceived`, 2            | Thread | The same fields, and the Input's attachments in order, each with its content id, name, content type and size in bytes. Reading version 1 gives no attachments. |
| `RunStarted`, 1               | Thread | The Thread's id, the Run's id, and the id of the Input that started it.                                                                                        |
| `AssistantMessageRecorded`, 1 | Thread | The Thread's id, the Run's id, the message's id, and its text.                                                                                                 |
| `RunCompleted`, 1             | Thread | The Thread's id and the Run's id.                                                                                                                              |
| `RunStopped`, 1               | Thread | The Thread's id, the Run's id, and the Principal who stopped it (`owner`).                                                                                     |
| `RunFailed`, 1                | Thread | The Thread's id, the Run's id, and a message that says why it failed.                                                                                          |

The store adds an envelope to each event: a global sequence number that orders the whole log, the event's version within its stream, a unique event id, and the time it was recorded. Two writes of the same stream version fail on a unique index, so a conflicting write rolls back.

### Changing an event

The log is never pruned, so every stored event must stay decodable. An event's schema never changes in place. A change adds the next version of that event type and a step that upgrades the previous version as it is read. A test decodes a sample of every version the store has written.

## Projections

The projections hold the current state that reads and the decider use: the Agents, the Threads, the Inputs, the Runs and their status, and each Thread's messages in log order. A chat Input's text and its attachments are a `user` message, and an Assistant message recorded event adds the Agent's reply as an `assistant` message.

Every projection can be rebuilt by clearing it and applying the whole log in sequence order. The result equals the projections that the store kept live. A change to a projection's shape is a schema migration followed by a rebuild.

## Attachment content

An attachment's bytes are not in the log. The store keeps them in a content table in the same database file, one row per distinct content, keyed by its content id: the lowercase hexadecimal SHA-256 hash of the bytes. A row also holds the content type the server checked. The decision is [ADR-0008](decisions/0008-attachment-content.md).

- Receive Input writes a row for each attachment whose content is new, in the same transaction as Input received. Content the store already holds is not written again, whichever Input or Thread named it first.
- The content table is not a projection. Rebuilding the projections neither clears nor reads it, and the rebuilt projections name the same content ids.
- The store never deletes a row.

An attachment is accepted when it meets these rules. The server checks them before it sends any command, and the chat page checks them before it sends anything.

| Kind      | Accepted when                                                                                    | Content type stored                                                    |
| --------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| Image     | Its bytes begin as a PNG, JPEG, WebP or GIF file does, and it is at most 5 MB (5,242,880 bytes). | `image/png`, `image/jpeg`, `image/webp` or `image/gif`, from the bytes |
| Text file | Its bytes are valid UTF-8 with no NUL character, and it is at most 200 KB (204,800 bytes).       | `text/plain; charset=utf-8`                                            |

An Input carries at most four attachments. An attachment's name is the file's name without any directory: 1 to 255 Unicode code points with no control character. The name is for display only; the content type comes from the bytes, never from the name or the type the client claims. Bytes that begin as an image are an image, whatever the part's `type` says; other bytes meet the text rule or are refused. The avatar upload checks leading bytes the same way and keeps its own rules (see [configuration.md](configuration.md)).

## Topics and pins

The store adds two projections, Topics and Thread filing. Both start empty on upgrade. An absent filing means Unfiled and unpinned, including for every historical `ThreadOpened` version 1. No earlier event writes either projection. Rebuild both in global event order alongside the other projections. The id of a Topic stays fixed across renames. Removing a Topic clears its membership in one transaction, preserving pins, messages and Runs. A move changes only membership and setting a pin changes only the pin. These edits work during a Run and never change activity time, model context or the selected transcript.

A Topic belongs to the permanent Agent id. Trim names and require 1–80 Unicode code points on one line. Compare trimmed names in lowercase within the Agent, reserving “All Threads” and “Unfiled”. A Topic's revision is the event id of its creation, latest rename or latest membership change, whichever came last. Both the previous and next Topic change revision on a move between them. Renaming or removing requires the revision shown when editing or confirming began. A changed membership invalidates confirmation even when the total stayed the same. A pin or a new reply does not invalidate it. Repeating the current name, destination or pin with valid preconditions records nothing.

`POST /api/threads` accepts a JSON object. The server supplies the hosted Agent id and generates a fresh Topic id on creation. Each row below lists the required fields in addition to `action`.

| `action` | Fields                                                                                                            |
| -------- | ----------------------------------------------------------------------------------------------------------------- |
| `create` | `name`                                                                                                            |
| `rename` | `topicId`, `revision`, `name`                                                                                     |
| `remove` | `topicId`, `revision`                                                                                             |
| `move`   | `threadId`, `from` (expected current Topic id), `topicId` (destination). Either Topic id may be null for Unfiled. |
| `pin`    | `threadId`, `pinned` (boolean)                                                                                    |
| `settle` | `threadId`                                                                                                        |
| `return` | `threadId`                                                                                                        |

Success returns 200 with the new `topicId` for creation or an empty JSON object for other changes. Bad request shapes return 400, rejected commands return 409 and store or configuration errors return 500. Errors carry an `error` sentence. A refusal leaves the store unchanged. Refresh the view before retrying a conflict.

## Settling

A Thread is Settled from its Thread settled event until its next Thread returned event. The Thread filing projection holds the time a Thread settled, taken from the Thread settled event's envelope, or nothing for a Thread in the list. An absent filing means not settled, including for every Thread opened before this projection column existed. Rebuilding applies both events in log order with the other filing events.

- Settle Thread is rejected while the Thread has a Run that is `running`, and Start Run is rejected for a settled Thread, so a settled Thread never has one. A Thread whose last Run completed, stopped or failed can be settled, and so can a Thread with no Run.
- Receive Input on a settled Thread records Input received and then Thread returned in the same transaction, so any new Input returns the Thread: a chat message, Send again, and later a Request, a Schedule firing or a Trigger event. The first transaction of [a chat message](#a-chat-message) therefore returns a settled Thread before its Run starts, and a rejection there leaves the Thread settled.
- Return Thread returns a settled Thread with no Input. The chat page sends it for Undo and for Return to Threads.
- Settling and returning change only the settled time. They leave the Thread's Topic, its pin, its messages, its Runs, its activity time and every Topic's revision unchanged, and the model context is the same before and after.
- A Thread that settles itself is later work: once Approvals and the other asks exist, a Thread whose owner answered one settles when the Run that waited completes, unless the Thread is pinned. That rule will send Settle Thread from the Run's own transaction.

A `settle` that names a Thread with a `running` Run is answered with 409 and "This Thread has a reply in progress. Settle it when the reply finishes." Repeating `settle` on a settled Thread, or `return` on a Thread in the list, is answered with 200 and records nothing.

## Agent settings

At the first server open without settings, one transaction records Configure Agent and seeds Identity, Instructions, Model and Status phrases with Save Agent section. The settings projection holds the latest event per section and uses its event id as the section revision. With an existing log the new projection starts empty, since no earlier event supplies a section. The initial id is the configured name, so all existing Thread ownership comparisons stay valid. Every later server open reads the four saved sections before recovery. Configure Agent records what a Run uses and never overwrites those sections.

New saves use `AgentSectionSaved` version 2 for every section. On read, validate version 1 with its original schema, then drop only the Identity color. The stored events, ids, section revisions and projection shape stay unchanged. Replaying an old log gives the same settings as opening it directly. A [theme](configuration.md#chat-themes) belongs to the browser and never produces an Agent event.

Identity contains the editable name and optional image (the original file or URL reference, or uploaded image data). Instructions contains text. Model contains the provider name, model id and optional check time. Status phrases contains the [six phrase lists](configuration.md#status-phrases). Each edit appends just the section being saved. The server resolves the selected provider against the current server configuration. Neither events nor browser responses include provider key values.

- `GET /api/agent/settings` returns the four saved sections with their revisions and the configured provider names. The browser gets a displayable avatar URL instead of a server path.
- `GET /api/agent/models?provider=<name>` returns the model ids from a configured provider. Both this request and a Model save use the server's endpoint and key pairing.
- `POST /api/agent/settings` takes one section and its expected revision as JSON. An omitted replacement image keeps the saved one. A successful save returns the current settings. A stale revision returns 409. A validation or provider failure returns an explanation and leaves the previous values committed. The server never sends a test chat message.

The settings response has the following shape. The revision strings are opaque. The optional `identity.avatarUrl` points to a remote image or the server's avatar route. A Model saved through Settings also has a `checkedAt` ISO timestamp.

```json
{
  "providers": ["Default", "Fleet gateway"],
  "revisions": { "identity": "a", "instructions": "b", "model": "c", "phrases": "d" },
  "identity": { "name": "Odin" },
  "instructions": "Answer briefly.",
  "model": { "provider": "Default", "model": "claude-sonnet-5-5" },
  "phrases": {
    "thinking": [],
    "replying": [],
    "waiting": [],
    "waiting.approval": [],
    "waiting.question": [],
    "waiting.secret": []
  }
}
```

The models response is `{ "models": ["claude-sonnet-5-5"] }`. To save, send `{ "section": "instructions", "revision": "b", "value": "Answer in German." }`. Use the matching value from the response for the other sections, omitting server-owned `checkedAt` and `avatarUrl`. To replace an image, include `image` as a base64 image data URL in the Identity value. Errors have an `error` sentence and may include the affected `field` (`name`, `image`, `instructions`, `provider`, `model` or a phrase list key).

## A chat message

`POST /api/chat` takes an AG-UI run input. Its `threadId` names the Thread and its `runId` names the Run. The newest user message is the Input. Its `content` is a string, or an array of parts: text parts, whose text is joined, and up to four attachment parts in the order the owner added them.

| Attachment part | Shape                                                                                                                                                                                      |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A new image     | `{ "type": "image", "source": { "type": "data", "value": <base64>, "mimeType": <type> }, "metadata": { "name": <file name> } }`                                                            |
| A new text file | `{ "type": "document", "source": { "type": "data", "value": <base64>, "mimeType": "text/plain" }, "metadata": { "name": <file name> } }`                                                   |
| A stored one    | The same `type` and `metadata`, with `"source": { "type": "url", "value": "/api/attachments/<content id>" }`. Send again uses it to send an Input's attachments again without their bytes. |

An Input needs text, an attachment, or both. For a new Thread only, an optional nonempty `forwardedProps.topicId` string requests initial filing in the Open Thread command. Omit it for Unfiled or any continuation, including Send again. A malformed value returns 400. A rejected filing rolls back the entire first message transaction. The store, not the client, holds the Thread's history:

1. A request with a `Last-Event-ID` header is a reconnect, not a new message: see [Following a Run](#following-a-run). It records nothing.
2. The request is checked before anything is recorded. A request with no user message, a user message with neither text nor an attachment, or a `runId` that is empty or contains a carriage return or a line feed, is answered with 400. So is an attachment part with another shape, or one that breaks a rule in [Attachment content](#attachment-content): the `error` sentence names the rule, and the file when the rule is about one file. It uses the Agent's name, Odin in these examples: "report.pdf can't be attached. Odin takes images and text files.", "clip.png is 48 MB. Images can be up to 5 MB.", "notes.txt is 1.2 MB. Text files can be up to 200 KB.", "data.txt can't be attached. Text files must be UTF-8 text.", "A file's name can't be used. Rename it and attach it again.", "An attachment couldn't be read. Attach it again." for an image or document part that is malformed, whose data is not base64, or whose URL names no content id, "A message can hold only text, images and text files." for any other part, "A message needs text or an attachment." or "A message can carry 4 attachments." A configuration problem, including a missing model key, is answered with 500 and the message that says what to fix (see [configuration.md](configuration.md)).
3. The server takes the saved settings for this request and records the Agent with Configure Agent using its stable id.
4. One transaction runs three commands: Open Thread opens the Thread for that Agent the first time its id is seen, Receive Input records the newest user message in the request as a chat Input from the owner, with its attachments, and Start Run starts the Run. The other messages in the request are ignored. When any of the three is rejected, none of them is recorded, and the request is answered with 409 and a body that says which rule was broken, such as "cliproxy.log is no longer available to send again. Attach the file again." for a stored attachment part whose content the store does not hold. A Thread that already has a `running` Run rejects Start Run this way.
5. The model receives the Thread's stored messages, which now end with the new Input. Each `user` message with attachments becomes its text, then each text file as a text part that names it (`<attachment name="cliproxy.log">`, the file's text, `</attachment>`, with `&`, `"`, `<` and `>` in the name escaped), then each image as an image part with its bytes inline. Every later Run of the Thread, a retry at boot included, sends them the same way.
6. The Run's stream chunks, text deltas included, go to the Run's live output and from there to the client as Server-Sent Events. Each event carries the chunk's offset in its `id` field. Deltas are not stored.
7. When the model finishes the Run, one transaction runs Record assistant message for each of the Run's messages that has text, with its whole text, and then Complete Run. A Run that the owner stops is recorded as [Stopping a Run](#stopping-a-run) says. A Run that ends any other way records Run failed and none of its messages: when the model reports an error, the stream fails or ends before the model finishes, the Run is interrupted, or the Run's outcome cannot be recorded. When Run failed cannot be recorded either, the failure is logged and the Run stays `running` until the owner stops it ([Stopping a Run](#stopping-a-run)) or [recovery at boot](#recovery-at-boot) settles it at the next start.

The Run does not depend on its client. When the client disconnects, the Run continues, its live output keeps growing, and its outcome is recorded as step 7 says. Several Threads can each have a `running` Run at the same time.

## A Run's live output

The live output is the sequence of a Run's stream chunks, kept in the Odin server's memory so that a client can follow the Run. Each chunk has an offset, an opaque string that the client sends back to continue after that chunk. The live output is not part of the Thread store and is not an event log: the store records only the messages that step 7 and [Stopping a Run](#stopping-a-run) name: a completed Run's whole messages, and a stopped Run's text so far. The decision is [ADR-0006](decisions/0006-live-output-in-memory.md).

- The live output starts with the Run and ends with the Run's last chunk.
- The server drops ended live outputs only when it creates a new one, for a new Run or for a follow from the first chunk of an unknown Run. Then it drops each live output that ended more than five minutes ago, and, while it holds more than 1024 live outputs, running or ended, the oldest ended ones. After its live output is dropped, a Run's result is read from the Thread's stored messages.
- A restart loses every live output. A Run that was `running` when the server stopped stays `running` in the store until [recovery at boot](#recovery-at-boot) settles it.

## Following a Run

A client follows a Run that is in progress, or whose live output is still kept, by reading its live output. Two requests do this:

- `GET /api/chat?runId=<run id>&offset=-1` reads the Run's live output from its first chunk.
- A request with a `Last-Event-ID` header, `GET` or `POST`, reads the live output after that offset. The offset names its Run. This is how a client reconnects after a dropped connection. When a `GET` has both, `Last-Event-ID` wins: a client that drops while following from the first chunk reconnects with its original `?offset=-1` and a `Last-Event-ID`, and reads on after the last chunk it saw.

Both answer with Server-Sent Events, as a chat message does, and keep streaming until the Run's last chunk. They record nothing, and they never start the model. A request for an unknown Run, or with an offset whose live output was dropped, ends the stream with an error. A `GET` with a `runId` and no offset is answered with 400.

## Stopping a Run

The owner stops a Run that is `running`, for example to end a reply they no longer need. The Thread keeps what the Run said before the stop took hold, so the reply the owner chose to end stays in the Thread.

`POST /api/chat/cancel` takes the JSON body `{ "runId": <run id>, "threadId": <thread id> }`. The chat client sends it when the owner presses Stop.

1. The request is checked before anything happens. A body that is not JSON, a `runId` or `threadId` that is missing or not text, and a `runId` that is empty or contains a carriage return or a line feed are answered with 400. A configuration problem is answered with 500 and the message that says what to fix.
2. When the Thread has no Run with that id, the request is answered with 404. When the Run has ended, it is answered with 409 and a body that says how the Run ended.
3. The server stops the Run. It aborts the model request at once, whether or not the model has sent any text yet.
4. One transaction runs Record assistant message for each of the Run's messages that has text so far, with the text so far, and then Stop Run with the owner as its Principal.
5. After the transaction commits, the Run's live output ends with an error event that says who stopped the Run, so every client that follows the Run sees it end and then finds the Run stopped. The request is answered with 204.

When the Run ends before the stop takes hold, for example because the model finishes or another stop is recorded first, the Run keeps that outcome and the request is answered with 409 and a body that says how the Run ended. When the stop cannot be recorded, the Run is recorded as failed, as step 7 of [A chat message](#a-chat-message) says, and the request is answered with 500.

A Run that is `running` in the store but that this server process is not running has nothing to abort: either its stream never started, or step 7 could not record how it ended. Stopping it records Stop Run alone, which frees its Thread without waiting for [recovery at boot](#recovery-at-boot).

A stopped Run is not retried. Its Input counts as answered by the messages the Run recorded before it stopped.

## Recovery at boot

A Run that is `running` when the Odin server opens its Thread store has no live process left to settle it. The server process that ran it stopped, by a crash or a restart, either before the Run ended or after it failed to record how the Run ended (step 7 of [A chat message](#a-chat-message)). One server process uses a database file ([ADR-0004](decisions/0004-one-host-no-remote-runners.md), [ADR-0006](decisions/0006-live-output-in-memory.md)). Recovery settles each such Run, so that its Thread is not left blocked and its Input is answered:

1. The server opens its Thread store when its server entry loads. At startup the built Node server validates the listener settings, binds the port and only then loads the entry, without waiting for a request. A failed validation or bind cannot start recovery. Under the development server and under `vp preview`, the entry loads at the first request of any kind, so a Run that a stopped process cut off stays `running` until then. When the open fails, including when the configuration cannot be read, the failure is logged, the server keeps running, and the next request that needs the store tries again.
2. When any Run is `running`, the server uses one transaction to recover the Runs. If the saved provider resolves, it first records the hosted Agent with Configure Agent using the saved id, instructions and resolved model. If the provider is missing, it skips Configure Agent so the store and Settings can still open. In both cases it sends Recover Run, with a new id for the retry, for each `running` Run. When the transaction fails, nothing is recorded and the open fails, so the next try recovers every Run again from the start.
3. The server starts each retry as it starts a Run for a chat message, from step 5 of [A chat message](#a-chat-message), with no client attached. The saved Agent answers it, and the model receives the Thread's stored messages, which end with the Input. The retry's live output is kept, and its outcome is recorded as step 7 says. When the retry cannot start, because the provider is missing, the model key is not set or the Thread’s owner id differs from the hosted Agent’s saved id, the server records Run failed for it with a reason that says what to fix.
4. The server answers no request that uses the store until each retry has either sent its first chunk to its live output or been recorded as failed. A Run's live output starts with a chunk that the server sends before the model answers, so this waits for no model. A client that loads the Thread and then follows its `activeRun` therefore finds the retry's live output.

Recovery never settles a Run that the same server process started, its retries included. A second opening of the store in one process, such as after the development server reloads its modules, therefore leaves that process's live Runs alone.

What a restart costs:

- The interrupted Run's partial reply is lost: it was in the lost live output, and a Run records its messages only when it completes or the owner stops it. The retry calls the model again, so its reply can differ from the one that was cut off.
- A client that was following the interrupted Run reconnects to the old Run's id. That live output is gone, so the stream ends with an error. Loading the Thread reports the retry as `activeRun`, and the client follows it from its first chunk.
- A retry that a second restart interrupts is failed and not retried again. This bounds a Run that stops the server every time it runs to two attempts. A retry that cannot start uses up the Input's retry too, so the Input is not answered after the cause is fixed.

Recovery is a step of the Odin server's own opening of the store, not of opening a store. Code that opens the store file for another reason, such as a test or an inspection tool, changes no Runs.

## Loading a Thread

`GET /api/chat?threadId=<thread id>` returns a JSON snapshot for API clients. The chat page itself restores a Thread through [the live Thread list and transcript](#the-live-thread-list-and-transcript). The snapshot contains the following fields.

- `messages`: the Thread's stored messages in log order, as chat messages with one text part each. A `user` message with attachments also has one part per attachment, in the shape of a stored attachment part above. A message's id is the sequence number of the event that recorded it, as a string.
- `activeRun`: `{ "runId": <id> }` for the Thread's `running` Run, or `null`. The client follows that Run as [Following a Run](#following-a-run) says.
- `interrupts`: always `null`. Odin has no Approvals yet.

A Thread that does not exist answers with no messages and no `activeRun`, because the first accepted message opens a Thread. Loading a Thread reads the configuration to find the database file, but it starts no Run of its own, so it does not need the model key. When the load is the request that opens the store, recovery at boot may start retries first. A configuration file that is missing or not valid is answered with 500 and the message that says what to fix.

## The live Thread list and transcript

`GET /api/threads` reads the hosted Agent's chat Threads by its saved id. Add `?threadId=<id>` to include one transcript. The response is JSON with three arrays from the same committed snapshot.

- `topics` lists the Agent's current Topics, including empty ones. Each has `id`, `name` and opaque `revision`. Unfiled has no Topic record.

- `threads` has one row per Thread with a chat Run, settled Threads included, newest activity first by event sequence. Each row has `threadId`, `topicId` (null for Unfiled), `pinned` (boolean), `settledAt` (the ISO time the Thread settled, or null for a Thread in the list), `title` (the first Input's text, or its first attachment's name when it has no text), `titleFromAttachment` (true when `title` is an attachment's name), `activityAt` (when the latest Run started or ended) and `latest` (the latest exchange without reply text). The list uses the latest Input's text and attachments for Send again, even when they differ from the title.
- `transcript` has one exchange per chat Input that started a Run, in Input order, for the selected Thread only. With no selection, an unknown Thread or one belonging to another Agent, this array is empty.

An exchange has `inputId`, `text` (the owner's message, empty when it has none), `attachments`, `runId`, `startedAt` and `status`. Each attachment has `id` (its content id), `name`, `contentType`, `size` in bytes and `url`, in the order the owner added them. The transcript adds `replies`, the recorded assistant message texts in order. Times are ISO timestamps from the event envelopes. A retry replaces the first attempt for its Input and adds `restartedAt`, the time recovery recorded the first failure. The latest attempt supplies the Run id, start time and outcome.

- A running Run is `thinking` until its first nonempty text delta, then `replying`. This distinction lives in server memory. Partial text comes only from [following the Run](#following-a-run).
- An ended exchange has `endedAt` and a status of `completed`, `stopped`, `failed` or `cut-off`. The last is a retry interrupted by a second restart, identified by recovery's second-interruption reason. Other failures, including a retry that cannot start, are `failed` with a `reason`. Only completed and stopped Runs have recorded replies.

The page refreshes this view while open and after actions. It follows only the selected active Run, rejoining from the beginning on a switch or reload. It discards live text when the stored outcome or a replacement Run arrives. A lost connection alone never signals failure of the Run. Stop names both the Thread and its current Run. Send again submits a fresh chat Input with a new Run id on the same Thread, with the same text and the same attachments as stored attachment parts. A refused submission keeps the draft and shows the server's explanation.

## Reading an attachment

`GET /api/attachments/<content id>` returns an attachment's bytes, so the chat page can show an image and open a file in a new tab. It records nothing and needs no model key.

- A content id that is not 64 lowercase hexadecimal characters is answered with 400. A content id the store does not hold is answered with 404.
- The response carries the stored content type, so a text file is always `text/plain; charset=utf-8` and never runs as a page, and `X-Content-Type-Options: nosniff`. Content never changes for its id, so the response may be cached for good.

## The database file

The store opens the file named by `store.file` in the configuration (see [configuration.md](configuration.md)), and creates it and its tables when they do not exist. Migrations run when the store opens.
