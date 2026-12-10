---
type: adr
title: ADR-0005 - The Thread store's event log is fully replayable
description: The Thread store keeps every event it records, and every projection can be rebuilt from the log. Event schemas are versioned and never break. Model text deltas are not events.
status: proposed
created: 2026-12-10
modified: 2026-12-10
---

# ADR-0005 - The Thread store's event log is fully replayable

## Context

[ADR-0002](0002-odin-owns-the-thread-store.md) makes the Thread store Odin's own. The store records state changes as events in a log and keeps projections, the tables that reads use, in the same transaction. A store of this kind either keeps every event or keeps a bounded window of recent events and treats its projections as the source of truth. T3 Code, whose pattern the store follows, keeps one day of events, because its Harness sessions write large and frequent snapshots.

Odin has one owner and a small number of Threads. Agents act while nobody is watching, under a Policy that allows some work without asking ([ADR-0003](0003-policy-decides-permissions.md)), so the owner needs a lasting record of what each Agent did.

## Decision

The Thread store keeps every event it records. The log is the source of truth, and every projection can be rebuilt from it.

- An event's type and its schema version are stored with it. A schema never changes in place: a change adds the next version, together with a step that upgrades the previous version when it is read. Every event in the log stays decodable.
- Model text deltas are not events. They go only to clients that are attached to a Run. A finished assistant message is recorded as one event.
- The store does not prune the log.

## Considered options

- **A bounded window, with projections as the source of truth.** Rejected. It suits a store with high write volume, which Odin does not have. It gives up the audit trail, and every change to a projection's shape needs a hand-written data migration. A bounded window can still be added to a replayable log later. A log that has been pruned cannot be made replayable again.
- **Every stream chunk as an event.** Rejected. Deltas would make up most of the log, and the stored data would depend on TanStack AI's chunk shape, which ADR-0002 keeps at the edge.

## Consequences

- A change to a projection's shape is a migration that alters its tables, followed by a rebuild from the log.
- A crash during a Run loses the text of the assistant message that was still streaming. The events recorded before the crash remain.
- Removing an event type, or changing its schema without a new version, breaks the log. A test decodes every version that the store has written.
