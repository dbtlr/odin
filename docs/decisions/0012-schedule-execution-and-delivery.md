---
type: adr
title: ADR-0012 - A Schedule executes independently of its destination Thread
description: The Thread store keeps private execution history per Schedule. Odin delivers a report to the destination when it is free, even when execution finished much earlier.
status: proposed
created: 2026-12-17
modified: 2026-12-17
---

# ADR-0012 - A Schedule executes independently of its destination Thread

## Context

A disk check due at 07:00 has to run even if the destination Thread is waiting for the owner until noon. That Thread already has its one active Run ([ADR-0010](0010-a-waiting-run.md)). Running the check inside the destination would either delay the check or break that invariant. It would also put diagnostic output into the owner's conversation and make the contents of that conversation available to the check.

## Decision

**A Schedule owns the work. The destination Thread receives the report.** The [Thread store](0002-odin-owns-the-thread-store.md) owns each Schedule from creation. The UI and the Agent's tools share its operations. Server configuration supplies Connections. Startup restores saved Schedules and never seeds them.

### Firing

A firing is one occurrence due under the rule. When Odin starts work for a firing, it claims that occurrence and advances the Schedule atomically. Keep the firing’s durable identity and due time with its execution record in the Schedule’s private execution history. A skipped firing starts no work. A restart cannot claim an occurrence twice. Use a stable Schedule identity as Principal. A display name, a move to another Thread or an owner answering an Approval cannot transfer authority between Schedules.

Intervals measure elapsed time. Calendar and five-field cron rules use a named time zone. Skip a local time that never occurs and use only the first occurrence of a repeated time. A nonexistent local time creates no debt.

Each Schedule limits its active executions, initially to one. Executions waiting for Approval count, even across a restart. Completed executions awaiting delivery do not. For downtime and reaching the limit, run once for the latest missed firing by default. A Schedule can instead skip missed firings or replay them in order within its limit. A busy destination affects delivery alone.

### Execution

Each execution starts one private Run with the firing as its Input. For a fixed action the scheduler records the tool call as the first step without a Model call. It can report the result directly or have the Agent interpret it. A Schedule with only instructions starts with the Agent. Delivery never starts a second Run.

Keep decisions, calls, outcomes, errors and any Agent steps together in the execution record. Apply [step recovery](0009-run-steps-and-records.md) and [durable waits](0010-a-waiting-run.md) to this work independently of the destination. Persist the start of a tool call before its effects and its result after. Reuse a recorded result. An interrupted write without a recorded result has an unknown outcome. Report it and never retry it automatically. Preserve each execution's own Approvals, grants and history boundary when it resumes. An Approval must reach the owner even when the destination is busy or reports are suppressed.

### Access

The Schedule never inherits the owner's rights. New Schedules have no external tools. Grant individual Connection tools and enforce access both when preparing the Agent's tools and at invocation. [Policy](0003-policy-decides-permissions.md) still decides calls. The owner can grant access to each of these independently, all off by default.

- **Destination history.** Take a snapshot when execution starts. Subsequent messages stay outside that firing's Context. Moving the Schedule clears this permission.
- **Shared memory.** Without permission omit the owner and memory briefs, subject index and memory lookups.
- **The Schedule's own previous executions.** Scope queries to the Schedule's identity even when several share a Thread. The owner and the Agent in owner chat can inspect private execution history on demand.

Keep lookup tools within the same limits as automatic Context, including access to Attachments and working briefs. A move preserves tool, memory and private execution history grants and advance approval for an unchanged fixed action. Check current restrictions on continuation. A resumed Run cannot enlarge its original scope.

Advance approval authorizes the scheduler to invoke one exact action per firing. Bind advance approval to the Schedule, named tool, fixed arguments and version enforced by the tool at execution. A changed action needs fresh approval before it can run under that authority. An unversioned tool remains available under ordinary Policy only. Record the matching advance approval. An Agent cannot reuse it, even by proposing the same call. A new target discovered by a script is a finding to report.

A direct owner request that requires no new permissions can take effect immediately under the default Policy. Present any new grants and fixed action together for one owner decision before activation. An unanswered or declined proposal confers no access. Changes to timing, concurrency, catch-up or reporting directly requested by the owner preserve an unchanged approved call and grants.

### Delivery

Capture the destination when execution starts. A move affects future executions. Work in progress and reports waiting for delivery keep the original destination, since they may include information from its history snapshot. Keep the finished report durable until that Thread can accept it. Default to one dedicated Thread per Schedule, with the option to choose an existing Thread. Publish the report once, linked to its firing, and record delivery in the same transaction. Delivering returns a Settled Thread. Use the recorded report for retries. A replay of the [event log](0005-replayable-event-log.md) reconstructs state without invoking a tool or sending another report.

Post every result by default. In findings and failures mode, suppress only an explicitly quiet success from the tool or from the Agent already interpreting its result. An unclear result, a finding or a failure gets a report. A quiet success has no pending delivery and leaves a Settled Thread alone.

## Alternatives and consequences

- Queuing the work in the destination Thread would tie timeliness to the owner's availability. A second concurrent Run there would also mix histories and Approvals.
- Storing only posted reports would lose quiet checks and the distinction between execution time and delivery time. Private history costs storage and requires access checks on every read.
- Repeating work after an interrupted delivery could repeat a consequential action. Separate execution and delivery records let the owner diagnose a delay without causing another effect.
