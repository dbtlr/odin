---
type: adr
title: ADR-0007 - The Thread store owns Agent settings after setup
description: JSON initializes the Agent and defines the providers a server offers. A stable Agent id keeps Threads attached across renames.
status: proposed
created: 2026-12-13
modified: 2026-12-14
---

# ADR-0007 - The Thread store owns Agent settings after setup

## Context

An Agent has one identity across its Threads. Earlier versions used its configured name as its key, including in the event log. Editing that key would hide its Threads and prevent recovery from answering an interrupted Run. The owner can now change the display name, instructions, model and status phrases from several devices while Runs continue.

## Decision

On the first server open without saved settings, take the Agent from JSON. Use its initial name as an immutable id, including on a new installation. On upgrade this selects exactly the Agent the old configuration selected. The old event fields `name` in Agent configured and `agentName` in Thread opened keep their original values. Other historical Agents stay separate. No event or Thread needs rewriting.

Initialize the four sections together before recovery. Each subsequent save appends the complete replacement for one section to the Agent stream. The latest event for each section gives its contents and revision. The id recorded with those settings identifies the single hosted Agent on later boots, regardless of edits to the seed. Display names never select an Agent. The [Thread store](../thread-store.md) can rebuild the settings from the log under [ADR-0005](0005-replayable-event-log.md).

The server keeps provider definitions in configuration. Each definition pairs an endpoint with the name of its key variable. The Model section stores the chosen provider name, model id and last successful save check time. The server checks the selected provider's model list again at save time, without requesting a completion. A missing key, unavailable list or absent model refuses the save. Initialization and ordinary Runs do not require list support.

Validate before committing. Check the edited section's revision inside the write transaction, including after a slow model check. A stale save preserves the newer settings. The owner keeps the draft and can discard it to see the new value. Failures leave the last committed configuration live. Each Run takes a snapshot when it starts, and again each time it continues after a wait or a restart ([ADR-0009](0009-run-steps-and-records.md), [ADR-0010](0010-a-waiting-run.md)). A model request in flight keeps the snapshot it began with.

## Alternatives

- Rewriting the JSON file would require write access to server configuration and coordination between file writes and the database.
- Reading the Agent from JSON again at every restart would undo saved edits.
- Changing keys on rename would require translating historical ownership on replay. Keeping the initial key separates ownership from presentation without changing old event schemas.

## Consequences

Back up the database along with server configuration and any referenced image files. Saved instructions and uploaded images remain in the history. Protect backups accordingly. Keep provider names stable. Removing a selected provider stops new Runs until it is restored or another one is selected. See [configuration](../configuration.md) for the recovery steps.

## Changelog

- 2026-12-14: A Run that a restart cut off continues as the same Run ([ADR-0009](0009-run-steps-and-records.md)), where a retry used to be a new Run. A Run takes its settings when it starts and again each time it continues, including after it waited for the owner ([ADR-0010](0010-a-waiting-run.md)).
