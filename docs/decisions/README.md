# Decisions

Architecture Decision Records for Odin. Each record states one decision, the context that forced it, and the options it rejected.

## How a status binds the work

| Status       | Meaning                                                                                                                                                                |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `proposed`   | The early shape of a decision, recorded ahead of the code that will rely on it. A violation is a warning that triggers a re-evaluation of the decision or of the work. |
| `accepted`   | Plans or code rely on the decision. A violation is an error. The language is locked; a change is made by a new record that supersedes this one.                        |
| `superseded` | Replaced by a later record, which it names. Kept for history.                                                                                                          |
| `deprecated` | No longer affects decisions. Kept with the reason it was retired.                                                                                                      |

## Index

| Record                                              | Status   | Decision                                                                                                                                                                           |
| --------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [ADR-0001](0001-odin-owns-the-agent-loop.md)        | proposed | Odin runs its own agent loop. A Harness is a worker that Odin delegates to.                                                                                                        |
| [ADR-0002](0002-odin-owns-the-thread-store.md)      | proposed | Odin builds on the stable TanStack AI core and owns its Thread store. It does not adopt `@tanstack/ai-harness`.                                                                    |
| [ADR-0003](0003-policy-decides-permissions.md)      | proposed | A deterministic Policy decides what runs, what a Judge reviews, and what waits for the owner. A model can only escalate, and a tool's own check can only raise its call to an ask. |
| [ADR-0004](0004-one-host-no-remote-runners.md)      | proposed | The Odin server runs on one host and has no remote runners.                                                                                                                        |
| [ADR-0005](0005-replayable-event-log.md)            | proposed | The Thread store keeps every event, and every projection can be rebuilt from the log.                                                                                              |
| [ADR-0006](0006-live-output-in-memory.md)           | proposed | A Run's live output is kept in the server's memory. A Run continues with no client attached, and a client reattaches by offset.                                                    |
| [ADR-0007](0007-agent-settings.md)                  | proposed | JSON initializes the Agent. The Thread store owns later edits and preserves Thread ownership across renames.                                                                       |
| [ADR-0008](0008-attachment-content.md)              | proposed | Attachment bytes are stored once in a content table beside the log. Events name them by hash, and no rebuild touches them.                                                         |
| [ADR-0009](0009-run-steps-and-records.md)           | proposed | A Run is recorded step by step and continues from its last step. Every Model call and its Context are kept beside the log.                                                         |
| [ADR-0010](0010-a-waiting-run.md)                   | proposed | A Run that waits for the owner is waiting, not ended. It holds no process, never expires, and every pause takes this path.                                                         |
| [ADR-0011](0011-loop-from-public-interfaces.md)     | proposed | Odin builds its tool loop on TanStack AI's public interfaces, writes its own where they fall short, and carries no patch.                                                          |
| [ADR-0012](0012-schedule-execution-and-delivery.md) | proposed | A Schedule keeps private execution history and delivers reports independently of the destination Thread.                                                                           |

## Adding a record

Number records in sequence (`0012-short-slug.md`). Use the frontmatter of an existing record. Add the record to the index in the same change.
