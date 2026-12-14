# The Thread store

The Thread store records Odin's Agents, Topics, Threads, filing, pins, settling, Inputs and Runs, with each Run's replies and tool calls. It lives in `@odin/core` and keeps its data in one SQLite database file. The decisions behind it are [ADR-0002](decisions/0002-odin-owns-the-thread-store.md), [ADR-0005](decisions/0005-replayable-event-log.md), [ADR-0008](decisions/0008-attachment-content.md) and [ADR-0009](decisions/0009-run-steps-and-records.md).

In this document an **event** is a record in the store's log. It is not an Input, and it is not a Trigger's external event. A **message** is an entry in the conversation the model sees. Its role is `user`, `assistant` or `tool`, which are the model's role names; the Agent's replies have the `assistant` role, and the result of a tool call has the `tool` role.

## How a change is made

Every change to the store is a command. The store handles a command in one SQLite transaction:

1. It reads the state that the command needs from the projections. For Receive Input, it also reads which reused attachment content the [content table](#attachment-content) holds.
2. The decider, a pure function, takes that state and the command and returns either a list of events or a rejection. The decider does no I/O and reads no clock. When the command changes nothing, the list is empty.
3. The store appends the events to the log and applies each event to the projections. When the command brings new [attachment content](#attachment-content), the store writes it in the same transaction.

When any step fails, the transaction rolls back and nothing is recorded. After the transaction commits, the store publishes the new events, in log order, to live subscribers.

A rejection is an ordinary result, not a crash. It says which rule the command broke.

## Commands

| Command                  | Events                                                                                        | Rejected when                                                                                                                                                                                                           |
| ------------------------ | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Configure Agent          | Agent configured, or none                                                                     | Never. It records nothing when the stored Agent already has the same instructions and model.                                                                                                                            |
| Save Agent section       | Agent section saved                                                                           | The Agent does not exist, the section revision is stale or the id differs from the hosted Agent.                                                                                                                        |
| Create Topic             | Topic created                                                                                 | The Agent is unknown, the id is taken, or the name is invalid or taken.                                                                                                                                                 |
| Rename Topic             | Topic renamed, or none                                                                        | The Topic is foreign, missing or stale, or the name is invalid or taken.                                                                                                                                                |
| Remove Topic             | Topic removed                                                                                 | The Topic is foreign, missing or stale.                                                                                                                                                                                 |
| Move Thread              | Thread moved, or none                                                                         | The Thread or destination is foreign or missing, or the source changed.                                                                                                                                                 |
| Set Thread pin           | Thread pin set, or none                                                                       | The Thread is foreign or missing.                                                                                                                                                                                       |
| Rename Thread            | Thread renamed, or none                                                                       | The Thread is foreign or missing, or the title is blank, longer than 80 code points or on more than one line. A title that equals the one the Thread shows records nothing.                                             |
| Settle Thread            | Thread settled, or none                                                                       | The Thread is foreign or missing, or it has a Run that is `running`. A Thread that is already settled records nothing.                                                                                                  |
| Return Thread            | Thread returned, or none                                                                      | The Thread is foreign or missing. A Thread that is not settled records nothing.                                                                                                                                         |
| Open Thread              | Thread opened, optionally followed by Thread moved, or none                                   | The Agent is unknown, the Thread belongs to a different Agent, or a requested initial Topic is foreign, missing or supplied for an existing Thread. An ordinary reopen for the same Agent records nothing.              |
| Receive Input            | Input received, followed by Thread returned for a settled Thread                              | The Thread does not exist, an Input with the same id exists, or the Input reuses an attachment whose content the store does not hold.                                                                                   |
| Start Run                | Run started, with what was in force                                                           | The Thread or the Input does not exist, the Input belongs to another Thread, the Input already started a Run, a Run with the same id exists, the Thread already has a Run that is `running`, or the Thread is settled.  |
| Record assistant message | Assistant message recorded, as a step of the Run                                              | The Run does not exist, or it has ended.                                                                                                                                                                                |
| Record Policy table      | Policy table recorded, or none                                                                | Never. It records nothing when the table is the last one recorded.                                                                                                                                                      |
| Decide tool call         | Tool call decided                                                                             | The Run does not exist or has ended, no reply of the Run made the tool call, the call has been decided, started or ended, or the table it names is not the last Policy table recorded.                                  |
| Start tool call          | Tool call started, as a step of the Run                                                       | The Run does not exist or has ended, no reply of the Run made the tool call, the call has started or ended, or the Policy has not decided it `allow`.                                                                   |
| End tool call            | Tool call ended, as a step of the Run                                                         | The Run does not exist or has ended, no reply of the Run made the tool call, or the call has ended. An end with the outcome `refused` is also rejected when the Policy has not decided the call, or decided it `allow`. |
| Complete Run             | Run completed                                                                                 | The Run does not exist, or it has ended.                                                                                                                                                                                |
| Stop Run                 | Tool call ended for each open tool call, then Run stopped                                     | The Run does not exist, or it has ended.                                                                                                                                                                                |
| Fail Run                 | Tool call ended for each open tool call, then Run failed                                      | The Run does not exist, or it has ended.                                                                                                                                                                                |
| Recover Run              | Run continued, Run completed, or Run failed, each after the Tool call ended events it records | The Run does not exist, or it has ended.                                                                                                                                                                                |

Record assistant message, Complete Run, Stop Run, Fail Run, and Recover Run name only the Run, and their events go to the Run's own Thread. Start Run also names what is in force for the Run: the revision of each Agent section, the model selection (the provider's name and the model id), and the server's version. Record assistant message also names the step of the Run it records, the [Model call](#model-calls-and-contexts) that produced the reply, and the tool calls the reply made. Decide tool call names the tool call, what the Policy decided on (the tool's Tool class and the Principal of the Input that started the Run), the outcome, the rule that gave it, the table it came from and whether an unreadable rule raised it to ask; it is not a step, and it commits in the same transaction as the call's start or its end. Start tool call names the step, the tool call, the tool's Tool class and the Principal of the Input that started the Run; the event copies the tool's name and the arguments from the reply. End tool call names the step, the tool call, its outcome, the content the model is sent as its result, and the milliseconds the tool ran. A tool call is open from the reply that made it until Tool call ended. Stop Run and Fail Run first record Tool call ended for each open tool call of the Run, as the steps after its last one: a call that started is `cut-off`, its outcome unknown, and a call that never started is `not-run`. So a Thread's next Context has a result for every tool call. Recover Run also names a new live output and what is in force. It decides from the Run's recorded steps:

- A Run whose recorded steps already end it records Run completed: its last recorded step is a reply that called no tool.
- A Run that already continued from its last recorded step, so that a restart cut it off twice at the same step, records Tool call ended for each open tool call, as Stop Run does, and then Run failed. A Run that a server from before continuation left running as the retry of its Input, the second Run of that Input, counts as continued once.
- Any other Run records Run continued: it continues under its own id from its last recorded step, with the new live output. First, each open tool call that started and whose Tool class is not read is recorded as `cut-off`, its outcome unknown, and Run continued names the last of those steps, the step it continues from ([ADR-0009](decisions/0009-run-steps-and-records.md)). An open read, and an open call that never started, are left for the continued Run to run.

[Recovery at boot](#recovery-at-boot) is the only sender of Recover Run. An Agent's permanent key is the name used at setup ([ADR-0007](decisions/0007-agent-settings.md)). Stop Run also names the Principal who stopped the Run. A Run is `running` from Run started, through any Run continued, until Run completed, Run stopped, or Run failed ends it, and its status is then `completed`, `stopped`, or `failed`. A Thread has at most one `running` Run; a queue for Inputs that arrive while a Run is `running` is later work.

## Events

Each event belongs to one stream: an Agent's events to `agent:<id>`, a Thread's events, including those of its Inputs and Runs, to `thread:<id>`, and the Policy's tables to `policy`.

| Event (type, version)         | Stream | Payload                                                                                                                                                                                                                                                 |
| ----------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AgentConfigured`, 1          | Agent  | The permanent key in the name field, instructions and resolved model selection.                                                                                                                                                                         |
| `AgentSectionSaved`, 1        | Agent  | The stable Agent id and a complete section. Identity includes the old color.                                                                                                                                                                            |
| `AgentSectionSaved`, 2        | Agent  | The same sections with color removed from Identity.                                                                                                                                                                                                     |
| `TopicCreated`, 1             | Agent  | Permanent Agent id, Topic id and name.                                                                                                                                                                                                                  |
| `TopicRenamed`, 1             | Agent  | Permanent Agent id, Topic id and replacement name.                                                                                                                                                                                                      |
| `TopicRemoved`, 1             | Agent  | Permanent Agent id and Topic id. Returns all current members to Unfiled.                                                                                                                                                                                |
| `ThreadMoved`, 1              | Thread | Thread id and destination Topic id, or null for Unfiled.                                                                                                                                                                                                |
| `ThreadPinSet`, 1             | Thread | Thread id and pinned boolean.                                                                                                                                                                                                                           |
| `ThreadSettled`, 1            | Thread | Thread id. The envelope's time is when the Thread settled.                                                                                                                                                                                              |
| `ThreadReturned`, 1           | Thread | Thread id.                                                                                                                                                                                                                                              |
| `ThreadRenamed`, 1            | Thread | Thread id, the Principal of the Run that made the change, and the trimmed title.                                                                                                                                                                        |
| `ThreadOpened`, 1             | Thread | The Thread's id and its Agent's permanent key.                                                                                                                                                                                                          |
| `InputReceived`, 1            | Thread | The Thread's id, the Input's id, its kind (`chat`), its Principal (`owner`), and its text.                                                                                                                                                              |
| `InputReceived`, 2            | Thread | The same fields, and the Input's attachments in order, each with its content id, name, content type and size in bytes. Reading version 1 gives no attachments.                                                                                          |
| `RunStarted`, 1               | Thread | The Thread's id, the Run's id, and the id of the Input that started it. Reading version 1 gives no record of what was in force.                                                                                                                         |
| `RunStarted`, 2               | Thread | The same fields, and what was in force: each Agent section's revision, the model selection's provider name and model id, and the server's version.                                                                                                      |
| `RunContinued`, 1             | Thread | The Thread's id, the Run's id, the step it continues from (0 when it has none), the id of its new live output, and what is in force, as in `RunStarted`.                                                                                                |
| `AssistantMessageRecorded`, 1 | Thread | The Thread's id, the Run's id, the message's id, and its text. Reading version 1 gives step 1 and no Model call.                                                                                                                                        |
| `AssistantMessageRecorded`, 2 | Thread | The same fields, the step of the Run it records, and the id of the Model call that produced it. Reading version 2 gives no tool calls.                                                                                                                  |
| `AssistantMessageRecorded`, 3 | Thread | The same fields, and the tool calls the reply made, in order: each with the id Odin gave it, the tool's name, and its arguments as the JSON text the model wrote. In a log from before Odin gave tool calls ids of their own, the id is the provider's. |
| `ToolCallStarted`, 1          | Thread | The Thread's id, the Run's id, the step, the tool call's id, the tool's name, its Tool class, the Principal of the Run's Input, and the arguments.                                                                                                      |
| `ToolCallEnded`, 1            | Thread | The Thread's id, the Run's id, the step, the tool call's id, its outcome, the content the model is sent as its result, and the milliseconds the tool ran.                                                                                               |
| `ToolCallEnded`, 2            | Thread | The same fields; the outcome can also be `refused`. Reading version 1 gives the event as written, since no call was refused before version 2.                                                                                                           |
| `ToolCallDecided`, 1          | Thread | The Thread's id, the Run's id, the tool call's id, its Tool class, the Principal, the outcome, the rule that gave it, the table's id, and the raised flag.                                                                                              |
| `PolicyTableRecorded`, 1      | Policy | The table's id and the table: each readable rule with its place, each unreadable rule with what is wrong and its text, and the default rows.                                                                                                            |
| `RunCompleted`, 1             | Thread | The Thread's id and the Run's id.                                                                                                                                                                                                                       |
| `RunStopped`, 1               | Thread | The Thread's id, the Run's id, and the Principal who stopped it (`owner`).                                                                                                                                                                              |
| `RunFailed`, 1                | Thread | The Thread's id, the Run's id, and a message that says why it failed.                                                                                                                                                                                   |

The store adds an envelope to each event: a global sequence number that orders the whole log, the event's version within its stream, a unique event id, and the time it was recorded. Two writes of the same stream version fail on a unique index, so a conflicting write rolls back.

### Changing an event

The log is never pruned, so every stored event must stay decodable. An event's schema never changes in place. A change adds the next version of that event type and a step that upgrades the previous version as it is read. A test decodes a sample of every version the store has written.

## Projections

The projections hold the current state that reads and the decider use: the Agents, the Threads, the Inputs, the Runs, each Run's tool calls, each Thread's messages in log order, each Thread's given title, each Thread's context pointer, and the search table of [History search](#history-search). A chat Input's text and its attachments are a `user` message, an Assistant message recorded event adds the Agent's reply as an `assistant` message with its tool calls, and a Tool call ended event adds the call's result as a `tool` message that names the call.

- A Run's row holds its status, its last recorded step (0 until it records one), the step of its last reply, the step it last continued from (none until Run continued), and the id of the live output a client follows: the Run's own id, until Run continued names another.
- A tool call's row holds the Run, the step of the reply that made it and its place in that reply, the tool's name, the arguments, and, once recorded, its Tool class, the Principal, the Policy's outcome, the rule that gave it, the table it came from and whether an unreadable rule raised it, the steps it started and ended at, its outcome and how long it ran.
- The Policy tables hold one row for each Policy table recorded, in log order. The last row is the table in force.
- A Thread's context pointer is the sequence number of an event in its stream. Thread opened sets it to the Thread's first event. The model's context is built from the Agent's instructions and the Thread's messages from the pointer on; the transcript and loading a Thread still read every message. No event moves the pointer yet: a Compaction will.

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

## Model calls and Contexts

Every request Odin sends a model is a Model call, and what it sent is its Context. Both are kept in tables in the same database file, beside the log. The decision is [ADR-0009](decisions/0009-run-steps-and-records.md).

A Model call row is written as the call begins and completed as it ends. It holds:

| Field                   | Holds                                                                                                                                                                                                                   |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Run, Thread and step    | The Run that made the call, its Thread, and the step of the Run the call records when it finishes.                                                                                                                      |
| Purpose                 | Why it was made: `reply`. A Judge's verdict and a Compaction add purposes later.                                                                                                                                        |
| Provider and model      | The configured provider's name and the model id.                                                                                                                                                                        |
| Parameters              | The request's fields other than its messages, tools and model, such as `stream`, as JSON.                                                                                                                               |
| Start, end, first chunk | When the call began and ended, and the milliseconds from its start to its first chunk.                                                                                                                                  |
| Outcome                 | `finished`, `failed` or `stopped`. A call that a restart cut off keeps its row with no end and no outcome.                                                                                                              |
| Usage and finish reason | Token usage and the finish reason as the model reported them.                                                                                                                                                           |
| Error                   | Why a call that did not finish ended.                                                                                                                                                                                   |
| Response                | The response as received: each whole message with its text and the tool calls it made, never deltas. A tool call here has the provider's id; the reply's record lists the same calls in the same order with Odin's ids. |
| Events                  | The ids of the history events the call produced: its replies.                                                                                                                                                           |

A Context is exactly what one Model call sent. Odin captures the request body as it goes out, through the `wrapFetch` option of TanStack AI's `chat()`, and records it before the request is sent. A Context is the body split into an envelope, the body with empty `messages` and `tools` arrays, and its parts in order: the Agent's instructions, then each message, then each tool offered. Later work adds recalled memories. Joining the parts back into the envelope reproduces the body byte for byte. A body that does not split exactly is kept as one part. The Model call's parameters are the body's fields other than its messages, the tools offered and the model.

- Each distinct part is stored once, under the SHA-256 hash of its stored form, so Contexts that resend the same history share it.
- An Attachment's bytes inside a part are named by content id ([ADR-0008](decisions/0008-attachment-content.md)): an image's base64 data, and a text file's text as the request escaped it. Reproducing the request reads them from the content table.
- A Context is a receipt. Nothing reads it to build a later request.
- Neither a provider key's value nor any request header is recorded.

The Model call and Context tables are not projections. Rebuilding the projections neither clears nor reads them, and the store never deletes a row.

## Topics and pins

The store adds two projections, Topics and Thread filing. Both start empty on upgrade. An absent filing means Unfiled and unpinned, including for every historical `ThreadOpened` version 1. No earlier event writes either projection. Rebuild both in global event order alongside the other projections. The id of a Topic stays fixed across renames. Removing a Topic clears its membership in one transaction, preserving pins, messages and Runs. A move changes only membership and setting a pin changes only the pin. These edits work during a Run and never change activity time, model context or the selected transcript.

A Topic belongs to the permanent Agent id. Trim names and require 1–80 Unicode code points on one line, with at least one character that shows. Compare trimmed names in lowercase within the Agent, reserving “All Threads” and “Unfiled”. A Topic's revision is the event id of its creation, latest rename or latest membership change, whichever came last. Both the previous and next Topic change revision on a move between them. Renaming or removing requires the revision shown when editing or confirming began. A changed membership invalidates confirmation even when the total stayed the same. A pin or a new reply does not invalidate it. Repeating the current name, destination or pin with valid preconditions records nothing.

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

## A Thread's title

A Thread shows the title from its first Input unless it was given one. Rename Thread gives it one: the title is trimmed and must be 1 to 80 Unicode code points on one line with at least one character that shows, the check a Topic's name takes. A line ends at any break Unicode makes mandatory, and a name of spaces, zero-width characters or fillers alone shows nothing. A Thread renamed shows the given title in the Thread list, in the header, in the Settled view and in the history tools, and `titleFromAttachment` is false for it. The Thread's last Thread renamed event gives the title, and the Thread's row holds it; a rebuild applies the events in log order and gives the same rows, and the migration that adds the column fills it from the log as a rebuild would. Rename Thread compares the trimmed title with the title the Thread shows now, so repeating it records nothing. Giving a renamed Thread its first Input's title records that title as its given title. The event records the Principal of the Run that made the change, and the Agent's own Run is the only one that renames so far. A rename changes only the title: it leaves the Thread's activity time, Topic, pin and settled state, the model's context and every Topic's revision unchanged, and it works during a Run. A title given by the Agent keeps the author of the first Input in the history tools, so text from outside Odin is still marked there (see [History search](#history-search)).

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
5. The model receives the Agent's instructions and the Thread's stored messages from its context pointer on, which now end with the new Input. Each `user` message with attachments becomes its text, then each text file as a text part that names it (`<attachment name="cliproxy.log">`, the file's text, `</attachment>`, with `&`, `"`, `<` and `>` in the name escaped), then each image as an image part with its bytes inline. Every later Run of the Thread, a Run that continues after a restart included, sends them the same way. A reply goes with the tool calls it made, and a tool call's result as a `tool` message that names the call. The model is offered the Agent's tools, and none when there are none, so the request of a Run with no tools carries no `tools` field. The request goes out as the Run's [Model call](#model-calls-and-contexts), whose row and Context are recorded first.
6. The Run's stream chunks, text deltas included, go to the Run's live output and from there to the client as Server-Sent Events. Each event carries the chunk's offset in its `id` field. Deltas are not stored.
7. When the model finishes its Model call cleanly, one transaction runs Record assistant message for each of its messages that has text, with its whole text and, on the last of them, the tool calls the call made, as step 1 of the Run, and records the Model call's end. A call that made tool calls and wrote no text records one message with no text and its tool calls. A message's end does not prove that the call finished: only the model's finish does, so a call cut off before it finishes records none of its tool calls, and none of them runs. A reply that called no tool is the Run's last step, and the next transaction runs Complete Run. A reply that called tools continues the Run through [the tool loop](#the-tool-loop). A Run that the owner stops is recorded as [Stopping a Run](#stopping-a-run) says. A Run that ends any other way records Run failed, with the Model call's end and none of that call's messages: when the model reports an error, the stream fails or ends before the model finishes, or the Run is interrupted. When Complete Run cannot be recorded after the reply committed, the Run records Run failed and keeps its recorded reply. When Run failed cannot be recorded either, the failure is logged and the Run stays `running` until the owner stops it ([Stopping a Run](#stopping-a-run)) or [recovery at boot](#recovery-at-boot) ends it at the next start.

The Run does not depend on its client. When the client disconnects, the Run continues, its live output keeps growing, and its outcome is recorded as step 7 says. Several Threads can each have a `running` Run at the same time.

## The tool loop

The Agent calls tools. Odin runs the loop itself: each Model call is one `chat()` of TanStack AI, limited to one model turn and offered the tools without their implementations, so the call ends with the tool calls the model made, and Odin runs them before the next Model call ([ADR-0011](decisions/0011-loop-from-public-interfaces.md)). Each step is recorded as it happens ([ADR-0009](decisions/0009-run-steps-and-records.md)), and the steps of a Run are numbered in the order they are recorded: a reply, each tool call's start and its result, the next reply, and so on.

Odin gives each tool call the model makes an id of its own when the reply is recorded: `call_` and 24 hexadecimal digits from a random UUID. A provider can reuse its ids, for example by numbering each response's calls from zero, and `chat()` takes a tool result in its input as the answer to any later call with the same id. Odin's id is the call's id in every record, command and projection, in the `TOOL_CALL_RESULT` chunk Odin sends, in the transcript, and in every later Context, so the model is never sent a provider's id again. The provider's id stays in the Model call's record of the response. Two calls in one reply that arrive with the same provider id are two calls, each with its own id. A log written before this keeps the provider's ids, and its Contexts are sent as recorded.

A tool is defined once, in a registry: its name, a description, an input schema, a Tool class (`read`, `reversible-scoped` or `consequential`), an implementation, and the text of its Approval, a request sentence and two button labels written from the call's real arguments. Nothing asks for an Approval yet. A definition does not depend on the loop, so the same tool can be served from Odin's MCP server later. The server registers the three history tools of [History search](#history-search) and the three [filing tools](#filing-tools), and the Policy decides every call before it starts.

After a reply that made tool calls, Odin takes the Run's open tool calls in the order the model made them. For each one:

1. A call to a tool the registry does not hold never starts and is never decided: End tool call records it as `failed`, with a sentence that says why and no time.
2. Otherwise the [Policy](configuration.md#the-policy) decides the call from the Principal of the Input that started the Run, the tool's name and its Tool class. It never reads the call's arguments. What the loop does with the outcome is separate from the decision:
   - `allow`: when the arguments do not fit the tool's input, End tool call records the call as `failed`, with why and no time, and the tool never runs. Otherwise Start tool call records the call, with its tool's Tool class and the Principal, before the tool runs.
   - `deny`: End tool call records the call as `refused`. The model is sent that the Policy denies the call, so Odin did not run it.
   - `ask` and `review`: the Judge and Approvals do not exist yet, so End tool call records the call as `refused`. The model is sent that the Policy asks the owner, or has a Judge review the call, and that Approvals are not available yet, so Odin did not run it.

   One transaction records the table in force with Record Policy table, the decision with Decide tool call, and then the call's start or its end. A call the Policy does not allow never reaches its tool.

3. The tool of a call that started runs, and End tool call records its outcome: `returned` with the tool's result as JSON, or `failed` with its error, and the milliseconds it ran.
4. The result goes to the Run's live output as a `TOOL_CALL_RESULT` chunk.

When every call has a result, the next Model call is made on the Thread's stored messages, which now end with the reply and the results. The loop ends with a reply that calls no tool. A Run may make at most 50 Model calls, counted across restarts, and a call that a restart cut off counts. Before each round of tool calls and the Model call that follows them, a Run that has already made 50 fails with a reason that says so, the tool calls of its last reply are recorded as `not-run`, and the live output ends with that reason. A stop interrupts a running tool, and [Stopping a Run](#stopping-a-run) records the open calls. A Run that continues after a restart first runs the tool calls it left open; see [Recovery at boot](#recovery-at-boot). A call that started before the restart was decided then and is not decided again: a read runs again under that decision, and any other call is cut off. A call that never started is decided under the table in force when the Run continues.

Only Odin answers tool calls. `chat()` produces a tool result of its own for a call to a tool it was not offered, and for a call whose id a tool result in its input already has; Odin drops every such `TOOL_CALL_RESULT`, wherever it arrives, and neither records it nor passes it on. The one-turn limit stops `chat()` from calling the model again on that result: it closes the Model call with a second `RUN_FINISHED` marked `loopStopped`, which Odin also drops. Any other chunk after a Model call has finished means the library went on to a second model turn by itself, and the Run fails with a reason that says the library answered a tool call on its own: nothing from that chunk on is recorded or passed on, the tool calls of the last reply are recorded as `not-run`, and the live output ends with that reason.

The transcript lists a refused call as one that did not run.

## The Policy's records

The Policy is a deterministic function of the Principal, the tool and its Tool class, and the Workspace ([ADR-0003](decisions/0003-policy-decides-permissions.md)). [configuration.md](configuration.md#the-policy) describes its table, how rules rank, and what an unreadable rule does. The model that runs the Thread has no way to change an outcome: nothing it writes reaches the Policy, and the store refuses Start tool call for a call the Policy has not decided `allow`.

- **The table in force.** The server reads the table from its configuration when it opens the Thread store, logs a warning for each rule it cannot read, and records the table with Record Policy table before it recovers any Run. The command records Policy table recorded only when the table differs from the last one recorded, so a server that restarts with the same file records nothing. The loop runs Record Policy table again in each decision's transaction, so the table a decision names is always the last one recorded.
- **A table's id** is the lowercase hexadecimal SHA-256 hash of the table as the event stores it: the readable rules, each with its place in the file counted from 1; the unreadable rules, each with its place (none for the whole section), what is wrong and its text; and the default rows. The same file always gives the same id, and the record holds the default rows, so a change to them is a change of table.
- **A decision** names its outcome, the rule that gave it, the table's id, and whether an unreadable rule raised the rule's `allow` or `review` to `ask`. A rule is named by its place in the file (`{ "source": "file", "rule": 2 }`) or, when no rule in the file matched, by the default row that decided (`{ "source": "default", "row": "owner-consequential" }`). The default rows are `owner-read`, `owner-reversible-scoped`, `owner-consequential`, `any-read` and `any-other`.
- **Each Run's table.** A Run names its table through the decisions of its tool calls. A Run that continues after a restart decides its remaining calls under the table in force then, so one Run's calls can name two tables.
- **Workspaces** do not exist yet. A rule that names a Workspace matches every call, and no decision names a Workspace.

## History search

The Agent reads its own history through three tools of Tool class `read`, which the server registers for the Agent whose Run calls them. Each reads the Threads of that Agent only: a Thread id of another Agent reads as not found, exactly as an id no Thread has. A Thread's text is read whether or not the Thread is settled, and Read a Thread includes the entries before the Thread's context pointer, which the model's context leaves out.

**The search table.** One row for each message with text: an Input's text, or an Agent reply's text. Its row id is the sequence number of the event that recorded the message, and it holds the text, the Thread id and who wrote it: `agent` for a reply, else the kind of the Input's Principal (`owner` for every chat Input). The table is a projection: applying Input received and Assistant message recorded adds a row, a rebuild clears it with the other projections and applies the whole log again, and the table after a rebuild equals the one kept live. The migration that adds the table fills it from the stored messages as a rebuild would. A tool call's result is not indexed. The table uses SQLite's full-text search; no tool input or output names it, so the ranking can change without a change to the tools.

**The query.** A query is plain words: the runs of letters and digits in it. Quotes, hyphens, colons, asterisks and the words AND, OR, NOT and NEAR have no meaning of their own; each is searched for as the word it is, or ignored when it holds no letter or digit. A passage matches when it has any of the words, and ranks higher for having more of them and for the rarer ones; passages of equal rank come newest first. A query with no word finds nothing. A search never fails because of its query.

| Tool             | Input                                                                   | Output                                                                                                                                                                  |
| ---------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search_history` | `query`; `limit` and `skip` optional                                    | `passages`, best first: `threadId`, `threadTitle`, `at`, `by` and `text`. `nextSkip` when more follow.                                                                  |
| `read_thread`    | `threadId`; `limit` and `skip` optional                                 | `threadId`, `title`, `total` entries, and `entries` in log order from `skip`: `at`, `by`, `text`, and `toolCalls` by `name` and `outcome`. `nextSkip` when more follow. |
| `list_threads`   | `topic` (a name, or `Unfiled`), `settled`, `limit` and `skip`, optional | `threads`, latest activity first: `threadId`, `title`, `topic`, `pinned`, `settled`, `latestActivity`, `latestRun`. `nextSkip` when more follow.                        |

A passage is the part of a message around the match. A result is text the model reads, so each is capped, and a page is cut at its cap with `nextSkip` as the `skip` that reads on: a search returns at most 10 passages of 400 characters, Read a Thread at most 20 entries of 1500 characters, List Threads at most 30 Threads, and a title is cut at 120 characters. A text that is cut ends with how many characters were left out. `latestRun` is the status of the Thread's latest Run, `running`, `completed`, `stopped` or `failed`, or null for a Thread with no Run. An unknown Topic name is a tool error.

**Outside text.** Text that came from outside Odin is marked in every result that carries it, the Thread title included. Text of the owner and of the Agent is not. Text of any other Principal, such as a Caller or a Trigger, is wrapped as `<outside-text from="…">…</outside-text>`, with its own `<` characters replaced so it cannot close the wrapper, and its entry has `outsideText: true`. The model reads it as quoted data, never as an instruction. Every Input today is the owner's chat message, so no result carries the mark yet.

## Filing tools

The Agent files its own Threads through three tools of Tool class `reversible-scoped`, which the server registers for each Run. Under the default Policy an owner's call of that class is allowed, so they run without asking, and the Policy still decides every call before it starts. Each tool acts on the Agent whose Run called it, through the command the owner's own change uses, so the rules of [Topics and pins](#topics-and-pins) and [a Thread's title](#a-threads-title) hold. A command the store rejects reaches the model as a tool failure whose text is the rejection's sentence.

| Tool            | Input                                                  | Command and output                                                                                                                                                                                                   |
| --------------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create_topic`  | `name`                                                 | Create Topic with a new Topic id. Returns `topic`, the name as stored.                                                                                                                                               |
| `move_thread`   | `threadId`, and `topic` (a Topic's name, or `Unfiled`) | Move Thread, with the Thread's current Topic read as the expected source. Returns `threadId`, `topic` and `moved`, false when the Thread was already there. A name that no Topic of the Agent has is a tool failure. |
| `rename_thread` | `title`                                                | Rename Thread on the Thread the Run is in, with the Principal of the Run's Input. It takes no Thread id. Returns `title` as stored and `renamed`, false when the Thread already had it.                              |

A Topic's name is found without regard to case, as Topic names are compared. Each tool carries the text of its Approval, written from the call's arguments: `create_topic` asks "Create the Topic “Fleet”?" with Create it and Don't create it, `move_thread` asks "Move “Fleet restart” to Infrastructure?" with Move it and Leave it, naming the Thread by its title, or by its id when the Agent has no such Thread, and `rename_thread` asks "Rename this Thread to “Fleet restart”?" with Rename it and Keep the title. A create or a move records its Topic or Thread change as the owner's does, and the tool call that made it records the Run and the Principal.

## A Run's live output

The live output is the sequence of a Run's stream chunks, kept in the Odin server's memory so that a client can follow the Run. Each chunk has an offset, an opaque string that the client sends back to continue after that chunk. The live output is not part of the Thread store and is not an event log: the store records only the steps that step 7, [the tool loop](#the-tool-loop) and [Stopping a Run](#stopping-a-run) name: a finished Model call's whole messages, each tool call and its result, and a stopped Run's text so far. The decision is [ADR-0006](decisions/0006-live-output-in-memory.md).

- A Run's first live output has the Run's id. A Run that [continues after a restart](#recovery-at-boot) streams to a new live output with an id of its own, which Run continued records, because the restart lost the first. A Run therefore has one live output per process that ran it.
- A live output starts with its part of the Run and ends with the Run's last chunk.
- The server drops ended live outputs only when it creates a new one, for a new Run or for a follow from the first chunk of an unknown Run. Then it drops each live output that ended more than five minutes ago, and, while it holds more than 1024 live outputs, running or ended, the oldest ended ones. After its live output is dropped, a Run's result is read from the Thread's stored messages.
- A restart loses every live output. A Run that was `running` when the server stopped stays `running` in the store until [recovery at boot](#recovery-at-boot) continues or ends it.

## Following a Run

A client follows a Run that is in progress, or whose live output is still kept, by reading its live output. Two requests do this:

- `GET /api/chat?runId=<live output id>&offset=-1` reads a live output from its first chunk. The parameter is named `runId` because the chat client sends it; it names the live output, which is the Run's id until the Run continues.
- A request with a `Last-Event-ID` header, `GET` or `POST`, reads the live output after that offset. The offset names its live output. This is how a client reconnects after a dropped connection. When a `GET` has both, `Last-Event-ID` wins: a client that drops while following from the first chunk reconnects with its original `?offset=-1` and a `Last-Event-ID`, and reads on after the last chunk it saw.

Both answer with Server-Sent Events, as a chat message does, and keep streaming until the Run's last chunk. They record nothing, and they never start the model. A request for an unknown live output, or with an offset whose live output was dropped, ends the stream with an error. A `GET` with a `runId` and no offset is answered with 400.

## Stopping a Run

The owner stops a Run that is `running`, for example to end a reply they no longer need. The Thread keeps what the Run said before the stop took hold, so the reply the owner chose to end stays in the Thread.

`POST /api/chat/cancel` takes the JSON body `{ "runId": <run id>, "threadId": <thread id> }`. The chat client sends it when the owner presses Stop.

1. The request is checked before anything happens. A body that is not JSON, a `runId` or `threadId` that is missing or not text, and a `runId` that is empty or contains a carriage return or a line feed are answered with 400. A configuration problem is answered with 500 and the message that says what to fix.
2. When the Thread has no Run with that id, the request is answered with 404. When the Run has ended, it is answered with 409 and a body that says how the Run ended.
3. The server stops the Run. It aborts the model request at once, whether or not the model has sent any text yet, and interrupts a tool that is running.
4. One transaction runs Record assistant message for each of the Run's messages that has text so far, with the text so far and no tool calls, records the Model call's end as `stopped`, and then runs Stop Run with the owner as its Principal. Stop Run first records each open tool call: one that started is `cut-off`, and the model is told that the owner stopped the Run while it ran, so its outcome is unknown; one that never started is `not-run`. This holds for a read too, and so the Thread's next Run sends the model a result for every tool call.
5. After the transaction commits, the Run's live output ends with an error event that says who stopped the Run, so every client that follows the Run sees it end and then finds the Run stopped. The request is answered with 204.

When the Run ends before the stop takes hold, for example because the model finishes or another stop is recorded first, the Run keeps that outcome and the request is answered with 409 and a body that says how the Run ended. When the stop cannot be recorded, the Run is recorded as failed, as step 7 of [A chat message](#a-chat-message) says, and the request is answered with 500.

A Run that is `running` in the store but that this server process is not running has nothing to abort: either its stream never started, or step 7 could not record how it ended. Stopping it records Stop Run alone, which frees its Thread without waiting for [recovery at boot](#recovery-at-boot).

A stopped Run is not retried. Its Input counts as answered by the messages the Run recorded before it stopped.

## Recovery at boot

A Run that is `running` when the Odin server opens its Thread store has no live process left to run it. The server process that ran it stopped, by a crash or a restart, either before the Run ended or after it failed to record how the Run ended (step 7 of [A chat message](#a-chat-message)). One server process uses a database file ([ADR-0004](decisions/0004-one-host-no-remote-runners.md), [ADR-0006](decisions/0006-live-output-in-memory.md)). Recovery continues or ends each such Run from its last recorded step ([ADR-0009](decisions/0009-run-steps-and-records.md)), so that its Thread is not left blocked and its Input is answered:

1. The server opens its Thread store when its server entry loads. At startup the built Node server validates the listener settings, binds the port and only then loads the entry, without waiting for a request. A failed validation or bind cannot start recovery. Under the development server and under `vp preview`, the entry loads at the first request of any kind, so a Run that a stopped process cut off stays `running` until then. When the open fails, including when the configuration cannot be read, the failure is logged, the server keeps running, and the next request that needs the store tries again.
2. When any Run is `running`, the server uses one transaction to recover the Runs. If the saved provider resolves, it first records the hosted Agent with Configure Agent using the saved id, instructions and resolved model. If the provider is missing, it skips Configure Agent so the store and Settings can still open. In both cases it sends Recover Run, with a new live output id and the saved settings in force, for each `running` Run. A Run whose last recorded step is a reply that called no tool completes without another model call. A Run cut off twice at the same step fails. Every other Run continues, and a tool call it left started, with no result, whose Tool class is not read is recorded as cut off in the same transaction. When the transaction fails, nothing is recorded and the open fails, so the next try recovers every Run again from the start.
3. The server runs each continued Run as it runs a Run for a chat message, under the Run's own id and with no client attached. Its next step is the one after the Run's last recorded one. It first runs the open tool calls of its last reply, as [the tool loop](#the-tool-loop) does: a read that the restart cut off runs again, without a second Tool call started, and a call that never started runs as any call would. Then it goes on from step 5 of [A chat message](#a-chat-message) with its next Model call. The saved Agent answers it, and the model receives the Thread's stored messages from the context pointer on, which end with the Input. Its new live output is kept, and its outcome is recorded as step 7 says. When the Run cannot continue, because the provider is missing, the model key is not set or the Thread’s owner id differs from the hosted Agent’s saved id, the server records Run failed for it with a reason that says what to fix.
4. The server answers no request that uses the store until each continued Run has either sent its first chunk to its live output or been recorded as failed. A live output starts with a chunk that the server sends before the model answers, so this waits for no model. A client that loads the Thread and then follows the live output it names therefore finds it.

Recovery never ends a Run that the same server process is running, the Runs it continued included. A second opening of the store in one process, such as after the development server reloads its modules, therefore leaves that process's live Runs alone.

What a restart costs:

- The Model call that was in progress is lost, with its partial reply: the reply was in the lost live output, and a reply is recorded only when its call finishes cleanly or the owner stops the Run. Its Model call row stays, with no end. The Run calls the model again from its last recorded step, so its reply can differ from the one that was cut off. Steps recorded before the restart are never repeated: a Run whose last reply called no tool completes at the next start without calling the model, and a tool call with a recorded result never runs again.
- A tool call that was running is lost with its result. Odin repeats nothing it cannot prove safe ([ADR-0009](decisions/0009-run-steps-and-records.md)): a read runs again, and any other call is recorded as `cut-off`. The model is sent that the server restarted while the call ran, that its outcome is unknown, that Odin did not run it again, and that it should check whether the call took effect before calling it again. The model decides; a call it makes again goes through the loop like any other.
- A client that was following the cut-off Run reconnects to the lost live output, and the stream ends with an error. Loading the Thread names the Run's new live output, and the client follows it from its first chunk.
- A Run is continued at most once from the same step. When a restart cuts it off again before it records another step, Recover Run fails it. This bounds a Model call that stops the server every time it runs to two attempts. The bound is per step: a Run that records a step between restarts continues again, so a later Run that calls tools makes at most two attempts at each of its steps. A Run that cannot continue uses up its attempt too, so its Input is not answered after the cause is fixed.

Recovery is a step of the Odin server's own opening of the store, not of opening a store. Code that opens the store file for another reason, such as a test or an inspection tool, changes no Runs.

## Loading a Thread

`GET /api/chat?threadId=<thread id>` returns a JSON snapshot for API clients. The chat page itself restores a Thread through [the live Thread list and transcript](#the-live-thread-list-and-transcript). The snapshot contains the following fields.

- `messages`: the Thread's stored `user` and `assistant` messages in log order, as chat messages with one text part each. A tool call's result, and a reply that only called tools, are left out. A `user` message with attachments also has one part per attachment, in the shape of a stored attachment part above. A message's id is the sequence number of the event that recorded it, as a string.
- `activeRun`: `{ "runId": <live output id>, "run": <Run id> }` for the Thread's `running` Run, or `null`. `runId` names the live output to follow, because the chat client joins the `runId` it is given; it equals `run` until the Run continues after a restart. The client follows it as [Following a Run](#following-a-run) says.
- `interrupts`: always `null`. Odin has no Approvals yet.

A Thread that does not exist answers with no messages and no `activeRun`, because the first accepted message opens a Thread. Loading a Thread reads the configuration to find the database file, but it starts no Run of its own, so it does not need the model key. When the load is the request that opens the store, recovery at boot may continue Runs first. A configuration file that is missing or not valid is answered with 500 and the message that says what to fix.

## The live Thread list and transcript

`GET /api/threads` reads the hosted Agent's chat Threads by its saved id. Add `?threadId=<id>` to include one transcript. The response is JSON with three arrays from the same committed snapshot.

- `topics` lists the Agent's current Topics, including empty ones. Each has `id`, `name` and opaque `revision`. Unfiled has no Topic record.

- `threads` has one row per Thread with a chat Run, settled Threads included, newest activity first by event sequence. Each row has `threadId`, `topicId` (null for Unfiled), `pinned` (boolean), `settledAt` (the ISO time the Thread settled, or null for a Thread in the list), `title` (the title the Thread was given, else the first Input's text, or its first attachment's name when it has no text), `titleFromAttachment` (true when `title` is an attachment's name), `activityAt` (when the latest Run started or ended) and `latest` (the latest exchange without reply text). The list uses the latest Input's text and attachments for Send again, even when they differ from the title.
- `transcript` has one exchange per chat Input that started a Run, in Input order, for the selected Thread only. With no selection, an unknown Thread or one belonging to another Agent, this array is empty.

An exchange has `inputId`, `text` (the owner's message, empty when it has none), `attachments`, `runId`, `liveOutput` (the id of the live output to follow for the Run), `startedAt` and `status`. Each attachment has `id` (its content id), `name`, `contentType`, `size` in bytes and `url`, in the order the owner added them. The transcript adds `replies`, the texts of the recorded assistant messages that have text, in order, and `toolCalls`, the Run's tool calls in the order the model made them. Each has `id`, the tool's `name`, and once recorded `startedAt`, `endedAt`, `outcome` (`returned`, `failed`, `cut-off` or `not-run`; a call the Policy refused is `not-run`) and `durationMs` (null when the tool did not run to an end). A call that never started has no `startedAt`, and one still running has no `endedAt`. The details of a completed or stopped reply list each call between the Run's start and its end; a failed or cut-off Run's details give its reason alone. Times are ISO timestamps from the event envelopes. A Run that continued after a restart adds `restartedAt`, the time recovery recorded Run continued, names its new live output, and takes that time as its `startedAt`, so its reply is timed from the continuation. In a log from before continuation, a retry replaces the first attempt for its Input and adds `restartedAt`, the time recovery recorded the first failure; the latest attempt supplies the Run id, start time and outcome.

- A running Run is `thinking` until its first nonempty text delta, then `replying`. This distinction lives in server memory. Partial text comes only from [following the Run](#following-a-run).
- An ended exchange has `endedAt` and a status of `completed`, `stopped`, `failed` or `cut-off`. The last is a Run that restarts cut off twice at the same step, or a retry from before continuation interrupted by a second restart, identified by recovery's reason. Other failures, including a Run that cannot continue, are `failed` with a `reason`. A completed or stopped Run has recorded replies. A failed or cut-off Run keeps the replies and tool calls it recorded before it failed.

The page refreshes this view while open and after actions. It follows only the selected active Run, by the live output its exchange names, rejoining from the beginning on a switch, a reload, or a new live output. It discards live text when the stored outcome or a replacement Run arrives. A lost connection alone never signals failure of the Run. Stop names both the Thread and its current Run. Send again submits a fresh chat Input with a new Run id on the same Thread, with the same text and the same attachments as stored attachment parts. A refused submission keeps the draft and shows the server's explanation.

## Reading an attachment

`GET /api/attachments/<content id>` returns an attachment's bytes, so the chat page can show an image and open a file in a new tab. It records nothing and needs no model key.

- A content id that is not 64 lowercase hexadecimal characters is answered with 400. A content id the store does not hold is answered with 404.
- The response carries the stored content type, so a text file is always `text/plain; charset=utf-8` and never runs as a page, and `X-Content-Type-Options: nosniff`. Content never changes for its id, so the response may be cached for good.

## The database file

The store opens the file named by `store.file` in the configuration (see [configuration.md](configuration.md)), and creates it and its tables when they do not exist. Migrations run when the store opens.

The store opens the file in SQLite's write-ahead log (WAL) journal mode, with a busy timeout of five seconds. In this mode readers do not wait for the writer, so another process can open the file read-only and read the log, the projections, and the Model call and Context records while the server writes, a Run streaming included. It sees the last committed state. Such a process must not write: one server process owns the file. Back up the file with SQLite's backup interface or while the server is stopped, so that the `-wal` file beside it is included.
