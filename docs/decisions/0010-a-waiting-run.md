---
type: adr
title: ADR-0010 - A Run that waits for the owner is waiting, not ended
description: Waiting is a Run status of its own. A waiting Run holds no process and no memory, never expires, and continues from its durable history when the owner answers. Every pause takes this path, however short.
status: proposed
created: 2026-12-14
modified: 2026-12-18
---

# ADR-0010 - A Run that waits for the owner is waiting, not ended

## Context

When the Policy's outcome for a tool call is ask ([ADR-0003](0003-policy-decides-permissions.md)), the Run cannot go on until the owner answers. The answer may come in seconds or after hours, and the Odin server may restart in between.

A Run's live output is kept in the server's memory ([ADR-0006](0006-live-output-in-memory.md)), and a Run whose stream ends before the model finishes is recorded as failed. A Run that pauses for an Approval ends its stream early too, so it needs an outcome that is not failure.

## Decision

`waiting` is a Run status, beside `running`, `completed`, `stopped` and `failed`. A waiting Run has not ended.

- **A waiting Run holds no process and no memory.** Everything it needs to continue is in the Thread's history or the Schedule’s private execution history ([ADR-0012](0012-schedule-execution-and-delivery.md)) ([ADR-0009](0009-run-steps-and-records.md)).
- **Every pause for the owner takes this path,** whether the answer comes in three seconds or three hours. There is no second path that holds a call open.
- **A wait never expires.** The owner's answer continues the Run, and stopping the Run ends it and retires what it asked, unanswered.
- **A restart leaves a waiting Run alone.** Recovery at boot acts only on Runs that were `running`.
- **A Thread with a waiting Run takes no new Input and cannot be settled,** as with a running Run.
- **The Run continues under its own id,** with a new live output, under the Agent settings in force when it continues. Each of its tool calls is decided under the Policy table in force when it is decided ([ADR-0003](0003-policy-decides-permissions.md)). An approved tool call runs exactly as it was approved. The model is told when the answer came.
- **A scheduled wait belongs to its firing.** It counts against the Schedule’s concurrency limit. A wait in the destination delays delivery alone. It cannot prevent another Schedule’s Approval from reaching the owner.
- **One status serves every kind of ask.** An Approval is the first. A question for the owner and a request for a secret wait the same way.

## Considered options

- **End the Run at the ask, and treat the owner's answer as a new Input that starts a new Run.** Rejected. The new Run would carry the owner as its Principal, so answering an Approval in a Caller's Thread would turn the rest of that work into the owner's.
- **Hold the tool call open in memory, and end the Run only after a time limit.** Rejected as the way to pause. A restart loses the held call, so the durable path must exist anyway, and holding adds a second way for an Approval to resolve, with a race when the answer arrives as the limit ends. Holding briefly before waiting stays open for work nested inside a tool call, where unwinding is costly.
- **Change the model library so a paused call stays open.** Rejected. The limit was Odin's reading of an early end as failure, not the library.

## Consequences

- A client follows more than one live output for one Run: one up to the ask, and one after the answer.
- Nothing in memory carries across a wait. A tool that keeps a session open between calls must reopen it or be resumable.
- An answer given hours later runs arguments the model chose hours earlier.
- Work nested inside a tool call, such as a delegated task, must be able to stop and be entered again when something inside it asks.

## Changelog

- 2026-12-17 — Keep a Schedule firing’s wait separate from any wait in the destination.
- 2026-12-18 — A continued Run keeps the Agent settings in force when it continues, and decides each tool call under the Policy table in force when the call is decided, since the owner can now save the Policy while a Run works (ADR-0003).
