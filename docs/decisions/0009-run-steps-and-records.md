---
type: adr
title: ADR-0009 - A Run is recorded step by step, with a record of every model call
description: Odin records each step of a Run as it happens, and a Run continues from its last recorded step. Every Model call and the Context it was sent are kept beside the log. The model's context is a view over the history from a per-Thread pointer.
status: proposed
created: 2026-12-14
modified: 2026-12-17
---

# ADR-0009 - A Run is recorded step by step, with a record of every model call

## Context

A Run that calls tools makes several model calls, with tool calls between them. Recording a Run only when it ends ([ADR-0005](0005-replayable-event-log.md), as first written) fails such a Run in two ways. A Run that waits hours for an Approval has nothing durable to continue from. A Run that a restart cuts off is answered by calling the model again from its Input, which repeats every tool call it already made, including a consequential one the owner approved.

The owner also needs to see what an Agent did and why: what the model was sent, what it answered, which tools ran, and what decided each one. That record is what troubleshooting and tuning depend on.

Each model call resends the whole context. The log is never pruned, so writing each request into it would copy the Thread again on every call.

## Decision

For a Run, Odin keeps three linked records in the Thread store's one database file.

| Record         | Holds                                                                                                                                                                                                                                 | Where                                                 |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Thread history | What the Thread shows and what a Run continues from: Inputs, replies with their tool calls, each tool call and its result, the Policy's outcome for each call, Judge verdicts, Approvals, answers, delivered reports and Compactions. | Events in the log. Projections are rebuilt from them. |
| Model call     | One request to the model and its response: its Run and step, its purpose, the model and parameters, timing, token usage, how it finished, and the response as received.                                                               | A table beside the log.                               |
| Context        | Exactly what one Model call was sent, as an ordered list of parts. Each distinct part is stored once.                                                                                                                                 | A table beside the log.                               |

- **Each step is recorded as it happens.** A reply is recorded when its model call finishes cleanly. A tool call is recorded before the tool runs, and its result after.
- **A Run continues from its last recorded step,** after an Approval or after a restart, under its own id. A tool call with a recorded result never runs again.
- **Odin repeats nothing it cannot prove safe.** A tool call of Tool class read that a restart cut off runs again. Any other tool call that had started and has no recorded result is recorded as cut off, with its outcome unknown. The model is told, and Odin does not run the call again itself.
- **Model calls and Contexts are not projections.** Like attachment content ([ADR-0008](0008-attachment-content.md)), a rebuild neither clears nor reads them. Odin keeps all of them. Because they sit beside the log, a later decision can trim them without breaking replay.
- **A Context is a receipt.** It never feeds a later model call. A provider key's value is never recorded.
- **The model's context is a view over the history.** Each Thread has a context pointer, which starts at the Thread's first event. Odin builds a context from the Agent's instructions, the latest working brief when present and the history from the pointer on.
- **A Compaction is an event.** It names the last history entry it covers, the summary that stands in for everything up to that entry, and the Model call that wrote the summary. Applying it moves the context pointer. It removes nothing from the history, and the pointer never lands between a tool call and its result. Only whole ended Runs can be covered, so the current Run and any open calls stay intact. See [Compaction](../thread-store.md#compaction).

## Scheduled work

For a scheduled Run, its execution record in the Schedule’s private execution history takes the place of Thread history ([ADR-0012](0012-schedule-execution-and-delivery.md)). The delivered report enters the destination’s history, search and later Context. The execution record stays private. A scheduled Agent uses the permitted snapshot, briefs and tools. A direct fixed action records its steps and outcome with the firing without inventing a Model call. Delivery has its own durable outcome.

## Model calls outside a Run

[Daily memory consolidation](../memory.md#daily-consolidation) belongs to an Agent and has no Run or step. Odin records the Model call and its Context together in a separate table beside the log in the same database. The Context is the whole request body. A daily snapshot changes between calls and has no Thread history to share. The record survives projection rebuilds. The rule that a Run must be running before its Model call can start still holds.

## Considered options

- **Record a Run's steps only when it waits or ends.** Rejected. A Run cut off between those points is retried from its Input, so it repeats the tool calls it already made.
- **Keep each exact request and response in the event log.** Rejected. The log would grow with every resend of the context, and it can never be trimmed.
- **Keep no exact request, and rebuild it from the history when needed.** Rejected. The code that builds a context changes over time, so a rebuilt request is a reconstruction and not proof of what was sent.
- **Ask the owner, or fail the Run, when a restart cuts off a tool call.** Rejected. Asking needs the owner after every restart in the middle of an action, including for Runs that started with nobody present. Failing ends work the model could have finished after checking what happened.

## Consequences

- The store grows with new content only, because Contexts share their parts.
- A call the Policy allows can run twice when a restart cuts it off and the model chooses to call it again. Such a call goes through the Policy like any other.
- The Thread store's commands, events, and recovery at boot change with the code that builds this ([thread-store.md](../thread-store.md)).
- Another process can read the store's tables to analyze an Agent's work, and the Agent can search its own history through a tool.

## Changelog

- 2026-12-17 — Compaction advances to a whole Run boundary. The brief and pointer replay from the log.
- 2026-12-16 — Record daily memory consolidation separately so that background work needs no invented Input or Run.

- 2026-12-17 — Extend step recording to private Schedule executions and separate delivery.
