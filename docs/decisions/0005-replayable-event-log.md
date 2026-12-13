---
type: adr
title: ADR-0005 - The Thread store's event log is fully replayable
description: The Thread store keeps every event it records, and every projection can be rebuilt from the log. Event schemas are versioned and never break. Model text deltas are not events.
status: proposed
created: 2026-12-10
modified: 2026-12-13
---

# ADR-0005 - The Thread store's event log is fully replayable

## Context

[ADR-0002](0002-odin-owns-the-thread-store.md) makes the Thread store Odin's own. The store records state changes as events in a log and keeps projections, the tables that reads use, in the same transaction. A store of this kind either keeps every event or keeps a bounded window of recent events and treats its projections as the source of truth. T3 Code, whose pattern the store follows, keeps one day of events, because its Harness sessions write large and frequent snapshots.

Odin has one owner and a small number of Threads. Agents act while nobody is watching, under a Policy that allows some work without asking ([ADR-0003](0003-policy-decides-permissions.md)), so the owner needs a lasting record of what each Agent did.

## Decision

The Thread store keeps every event it records. The log is the source of truth, and every projection can be rebuilt from it.

- An event's type and its schema version are stored with it. A schema never changes in place: a change adds the next version, together with a step that upgrades the previous version when it is read. Every event in the log stays decodable.
- Model text deltas are not events. They go only to a Run's live output in the server's memory ([ADR-0006](0006-live-output-in-memory.md)), which clients read. Each assistant message of a Run that completes is recorded as one event, in the same transaction as Run completed. A Run that the owner stops records the text of each message received before the stop took hold, in the same transaction as Run stopped, so that the reply the owner chose to end stays in the Thread. A Run that fails records none of its messages, so a message cut off by an error never enters a Thread's history.
- The store does not prune the log.

## Considered options

- **A bounded window, with projections as the source of truth.** Rejected. It suits a store with high write volume, which Odin does not have. It gives up the audit trail, and every change to a projection's shape needs a hand-written data migration. A bounded window can still be added to a replayable log later. A log that has been pruned cannot be made replayable again.
- **Every stream chunk as an event.** Rejected. Deltas would make up most of the log, and the stored data would depend on TanStack AI's chunk shape, which ADR-0002 keeps at the edge.

## Consequences

- A change to a projection's shape is a migration that alters its tables, followed by a rebuild from the log.
- A crash or a failure during a Run loses all of that Run's assistant messages. The events recorded before the Run ended remain. A Run now continues when its client disconnects ([ADR-0006](0006-live-output-in-memory.md)), so this holds for a crash, a restart, or a model failure. Recovery at boot answers the Input of a Run that a crash or a restart cut off with a new Run ([thread-store.md](../thread-store.md#recovery-at-boot)), so a restart loses the partial reply, and the retry answers the Input unless it is cut off too or cannot start. While a Run has no tools, nothing of it needs to be recorded before it ends. Runs that call tools will decide which parts are recorded while the Run is still going, because a retry would call those tools again.
- Removing an event type, or changing its schema without a new version, breaks the log. A test decodes every version that the store has written.

## Changelog

- 2026-12-10: A Run's assistant messages are recorded with Run completed, not as each message ends. The adapter marks a message ended before it reports that the stream broke, so recording at the message's end stored text that was cut off.
- 2026-12-10: A client that disconnects no longer ends a Run (ADR-0006), so only a crash, a restart, or a failure loses a Run's messages.
- 2026-12-11: Recovery at boot retries a Run that a restart cut off, so recording parts of a Run while it is still going waits for Runs that call tools.
- 2026-12-11: The owner can stop a Run. A stopped Run records its messages so far with Run stopped, so the reply the owner saw stays in the Thread.
- 2026-12-13: Attachment bytes live in a content table beside the log, not in events ([ADR-0008](0008-attachment-content.md)). The content table is not a projection, so rebuilding the projections from the log still holds.
