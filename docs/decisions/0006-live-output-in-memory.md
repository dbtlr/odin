---
type: adr
title: ADR-0006 - A Run's live output is kept in memory
description: The stream chunks a client follows while a Run is in progress are kept in the Odin server's memory, not in the Thread store. A Run continues with no client attached, and a client reattaches by offset to the live output.
status: proposed
created: 2026-12-10
modified: 2026-12-14
---

# ADR-0006 - A Run's live output is kept in memory

## Context

[ADR-0002](0002-odin-owns-the-thread-store.md) requires that a Run continues when no client is attached. A client that leaves and comes back, or whose connection drops, must then see the Run's output so far and follow the rest. That needs the Run's stream chunks, text deltas included, to be kept somewhere a later request can read them by offset.

[ADR-0005](0005-replayable-event-log.md) keeps deltas out of the Thread store's event log. The store records each complete reply when its model call finishes.

TanStack AI's stable core has a delivery-durability interface for this. A response that is given a durability adapter keeps pulling the Run's stream when the client disconnects, tags each Server-Sent Event with an offset, and serves reconnects and joins from the adapter. The core ships one adapter, which holds each Run's chunks in process memory and drops ended ones five minutes after they end, or sooner when it holds more than 1024 Runs. The chat client already reconnects with `Last-Event-ID` and rejoins a Run that a Thread's hydration reports in progress.

## Decision

A Run's live output, the chunks a client follows, is kept in the Odin server's memory through TanStack AI's in-memory delivery adapter. It is not stored in the Thread store.

- A client that disconnects detaches from the Run. The disconnect does not end the Run.
- A client reattaches by offset, or reads the live output from its start.
- A restart loses every live output. What a restart does to a Run that was in progress is the job of recovery at boot.

## Considered options

- **A live-output table in the Thread store's database.** Rejected for now. It would survive a restart, but nothing after a restart could use it: the model request that produced the chunks is gone, and a Run that recovery continues calls the model again from its last recorded step, which produces different text. It would also need a custom adapter with tailing reads across requests. It remains the path if a Run's output must outlive the process, for example when Runs move off the server process.
- **Each delta as a Thread store event.** Rejected by ADR-0005.
- **Odin's own streaming and reconnect protocol.** Rejected. The TanStack AI core and its chat client already implement detach, offsets, reconnect, and join, and they match on both sides.

## Consequences

- One Odin server process serves a Run and every client that follows it. [ADR-0004](0004-one-host-no-remote-runners.md) requires one host; this decision adds that one process on it serves the chat routes.
- A client that comes back after its Run's live output was dropped reads the result from the Thread's stored messages, not from the live output.
- The adapter's chunk types are TanStack AI's. They stay at the edge of the runtime and never enter the Thread store.
