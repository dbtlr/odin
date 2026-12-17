---
type: adr
title: ADR-0005 - The Thread store's event log is fully replayable
description: The Thread store keeps every event it records, and every projection can be rebuilt from the log. Event schemas are versioned and never break. A Run's steps are recorded as they happen, and model text deltas are not events.
status: proposed
created: 2026-12-10
modified: 2026-12-17
---

# ADR-0005 - The Thread store's event log is fully replayable

## Context

[ADR-0002](0002-odin-owns-the-thread-store.md) makes the Thread store Odin's own. The store records state changes as events in a log and keeps projections, the tables that reads use, in the same transaction. A store of this kind either keeps every event or keeps a bounded window of recent events and treats its projections as the source of truth. T3 Code, whose pattern the store follows, keeps one day of events, because its Harness sessions write large and frequent snapshots.

Odin has one owner and a small number of Threads. Agents act while nobody is watching, under a Policy that allows some work without asking ([ADR-0003](0003-policy-decides-permissions.md)), so the owner needs a lasting record of what each Agent did.

## Decision

The Thread store keeps every event it records. The log is the source of truth, and every projection can be rebuilt from it.

- An event's type and its schema version are stored with it. A schema never changes in place: a change adds the next version, together with a step that upgrades the previous version when it is read. Every event in the log stays decodable.
- Model text deltas are not events. They go only to a Run's live output in the server's memory ([ADR-0006](0006-live-output-in-memory.md)), which clients read.
- A Run's steps are recorded as they happen ([ADR-0009](0009-run-steps-and-records.md)). A reply is recorded as one event when its model call finishes cleanly, without waiting for the Run to end. A model call that reports an error, or whose stream breaks off, records no reply, so a message cut off by an error never enters a Thread's history. A Run that the owner stops records the text so far of the reply that was in progress when the stop took hold, in the same transaction as Run stopped, so that the reply the owner chose to end stays in the Thread.
- [Schedule execution and report delivery](0012-schedule-execution-and-delivery.md) are separate durable facts. Rebuild Schedule state, private execution history and pending reports from recorded events. Rebuilding performs no scheduled action and delivers no report.
- The store does not prune the log.

## Considered options

- **A bounded window, with projections as the source of truth.** Rejected. It suits a store with high write volume, which Odin does not have. It gives up the audit trail, and every change to a projection's shape needs a hand-written data migration. A bounded window can still be added to a replayable log later. A log that has been pruned cannot be made replayable again.
- **Every stream chunk as an event.** Rejected. Deltas would make up most of the log, and the stored data would depend on TanStack AI's chunk shape, which ADR-0002 keeps at the edge.

## Consequences

- A change to a projection's shape is a migration that alters its tables, followed by a rebuild from the log.
- A restart during a Run loses only the model call or the tool call that was in progress. The steps recorded before it remain, and the Run continues from the last of them ([ADR-0009](0009-run-steps-and-records.md)). A Run that fails keeps the steps it recorded and ends.
- The exact request and response of a model call are not events. They are kept beside the log ([ADR-0009](0009-run-steps-and-records.md)), so the log grows with the conversation and not with each resend of it.
- Removing an event type, or changing its schema without a new version, breaks the log. A test decodes every version that the store has written.

## Changelog

- 2026-12-10: A Run's assistant messages are recorded with Run completed, not as each message ends. The adapter marks a message ended before it reports that the stream broke, so recording at the message's end stored text that was cut off.
- 2026-12-10: A client that disconnects no longer ends a Run (ADR-0006), so only a crash, a restart, or a failure loses a Run's messages.
- 2026-12-11: Recovery at boot retries a Run that a restart cut off, so recording parts of a Run while it is still going waits for Runs that call tools.
- 2026-12-11: The owner can stop a Run. A stopped Run records its messages so far with Run stopped, so the reply the owner saw stays in the Thread.
- 2026-12-13: Attachment bytes live in a content table beside the log, not in events ([ADR-0008](0008-attachment-content.md)). The content table is not a projection, so rebuilding the projections from the log still holds.
- 2026-12-14: A Run's steps are recorded as they happen: each reply when its model call finishes cleanly, and each tool call, result and Approval ([ADR-0009](0009-run-steps-and-records.md)). This reverses the 2026-12-10 entry that recorded a Run's messages with Run completed. The reason for that entry still holds and is kept per model call: a reply is recorded only when its model call finished cleanly. Model call and Context records live in tables beside the log, not in events. Like the content table, they are not projections, so rebuilding the projections from the log still holds.

- 2026-12-17 — Include Schedules and their pending deliveries in the replay contract.
