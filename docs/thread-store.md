# The Thread store

The Thread store records Odin's Agents, Threads, Inputs, and Runs. It lives in `@odin/core` and keeps its data in one SQLite database file. The decisions behind it are [ADR-0002](decisions/0002-odin-owns-the-thread-store.md) and [ADR-0005](decisions/0005-replayable-event-log.md).

In this document an **event** is a record in the store's log. It is not an Input, and it is not a Trigger's external event. A **message** is an entry in the conversation the model sees. Its role is `user` or `assistant`, which are the model's role names; the Agent's replies have the `assistant` role.

## How a change is made

Every change to the store is a command. The store handles a command in one SQLite transaction:

1. It reads the state that the command needs from the projections.
2. The decider, a pure function, takes that state and the command and returns either a list of events or a rejection. The decider does no I/O and reads no clock. When the command changes nothing, the list is empty.
3. The store appends the events to the log and applies each event to the projections.

When any step fails, the transaction rolls back and nothing is recorded. After the transaction commits, the store publishes the new events, in log order, to live subscribers.

A rejection is an ordinary result, not a crash. It says which rule the command broke.

## Commands

| Command                  | Events                     | Rejected when                                                                                                                                   |
| ------------------------ | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Configure Agent          | Agent configured, or none  | Never. It records nothing when the stored Agent already has the same instructions and model.                                                    |
| Open Thread              | Thread opened, or none     | The Agent does not exist, or the Thread is already open for a different Agent. Opening it again for its own Agent records nothing.              |
| Receive Input            | Input received             | The Thread does not exist, or an Input with the same id exists.                                                                                 |
| Start Run                | Run started                | The Thread or the Input does not exist, the Input belongs to another Thread, the Input already started a Run, or a Run with the same id exists. |
| Record assistant message | Assistant message recorded | The Run does not exist, or it has ended.                                                                                                        |
| Complete Run             | Run completed              | The Run does not exist, or it has ended.                                                                                                        |
| Fail Run                 | Run failed                 | The Run does not exist, or it has ended.                                                                                                        |

Record assistant message, Complete Run, and Fail Run name only the Run, and their events go to the Run's own Thread. An Agent's key is its configured name. A Run is `running` from Run started until Run completed or Run failed ends it.

## Events

Each event belongs to one stream: an Agent's events to `agent:<name>`, and a Thread's events, including those of its Inputs and Runs, to `thread:<id>`.

| Event (type, version)         | Stream | Payload                                                                                    |
| ----------------------------- | ------ | ------------------------------------------------------------------------------------------ |
| `AgentConfigured`, 1          | Agent  | The Agent's name, its instructions, and its model selection.                               |
| `ThreadOpened`, 1             | Thread | The Thread's id and its Agent's name.                                                      |
| `InputReceived`, 1            | Thread | The Thread's id, the Input's id, its kind (`chat`), its Principal (`owner`), and its text. |
| `RunStarted`, 1               | Thread | The Thread's id, the Run's id, and the id of the Input that started it.                    |
| `AssistantMessageRecorded`, 1 | Thread | The Thread's id, the Run's id, the message's id, and its text.                             |
| `RunCompleted`, 1             | Thread | The Thread's id and the Run's id.                                                          |
| `RunFailed`, 1                | Thread | The Thread's id, the Run's id, and a message that says why it failed.                      |

The store adds an envelope to each event: a global sequence number that orders the whole log, the event's version within its stream, a unique event id, and the time it was recorded. Two writes of the same stream version fail on a unique index, so a conflicting write rolls back.

### Changing an event

The log is never pruned, so every stored event must stay decodable. An event's schema never changes in place. A change adds the next version of that event type and a step that upgrades the previous version as it is read. A test decodes a sample of every version the store has written.

## Projections

The projections hold the current state that reads and the decider use: the Agents, the Threads, the Inputs, the Runs and their status, and each Thread's messages in log order. A chat Input's text is a `user` message, and an Assistant message recorded event adds the Agent's reply as an `assistant` message.

Every projection can be rebuilt by clearing it and applying the whole log in sequence order. The result equals the projections that the store kept live. A change to a projection's shape is a schema migration followed by a rebuild.

## A chat message

`POST /api/chat` takes an AG-UI run input. Its `threadId` names the Thread and its `runId` names the Run. The store, not the client, holds the Thread's history:

1. The request is checked before anything is recorded. A request with no user message is answered with 400. A configuration problem, including a missing model key, is answered with 500 and the message that says what to fix (see [configuration.md](configuration.md)).
2. The configured Agent is recorded with Configure Agent.
3. One transaction runs three commands: Open Thread opens the Thread for that Agent the first time its id is seen, Receive Input records the newest user message in the request as a chat Input from the owner, and Start Run starts the Run. The other messages in the request are ignored. When any of the three is rejected, none of them is recorded, and the request is answered with 409 and a body that says which rule was broken.
4. The model receives the Thread's stored messages, which now end with the new Input.
5. Text deltas stream to the client and are not stored. When the model finishes the Run, one transaction runs Record assistant message for each of the Run's messages that has text, with its whole text, and then Complete Run. A Run that ends any other way records Run failed and none of its messages: when the model reports an error, the stream fails or ends before the model finishes, the client disconnects, or the Run's outcome cannot be recorded. When Run failed cannot be recorded either, the failure is logged and the Run stays `running`.

Two of these rules hold only until Runs continue with no client attached and survive a restart, which [ADR-0002](decisions/0002-odin-owns-the-thread-store.md) requires and a later change delivers: a Run fails when its client disconnects, and a Run's messages are recorded only when it completes.

## The database file

The store opens the file named by `store.file` in the configuration (see [configuration.md](configuration.md)), and creates it and its tables when they do not exist. Migrations run when the store opens.
