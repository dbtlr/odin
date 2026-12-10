---
type: adr
title: ADR-0001 - Odin owns the agent loop
description: Odin runs its own agent loop for every Thread. A Harness such as Claude Code or Codex is a worker that Odin delegates a task to, never the engine that runs a Thread.
status: proposed
created: 2026-12-10
modified: 2026-12-10
---
# ADR-0001 - Odin owns the agent loop

## Context

Odin hosts persistent Agents. An Agent is one identity with memory, tools, and many Threads that run at the same time. Odin must work with any model provider, and it must also be able to use coding Harnesses such as Claude Code and Codex.

"Use a Harness" has two readings. In the first, a Harness runs the Thread: its loop, its tools, and its permission prompts drive the conversation, and Odin normalizes the events. In the second, Odin runs the Thread and hands a bounded task to a Harness as a worker.

## Decision

Odin runs its own agent loop for every Thread. A Harness is reached only through a delegation tool. It never runs a Thread.

## Considered options

- **A pluggable loop, where any Thread can run on Odin's loop or inside a Harness.** Rejected. Every capability would have to work two ways, and Odin would need a normalized event model across Harnesses. The adapters that do this in T3 Code run to more than ten thousand lines for each Harness.
- **A Harness-only loop, where Odin is a shell around one Harness.** Rejected. Model choice would be limited to what that Harness runs, and Odin would have no runtime of its own to build on.

## Consequences

- Tools, memory, the Policy, and the sandbox are Odin's own. They do not depend on any Harness.
- A Harness-run Thread stays possible later at low cost, because each tool is defined once and can also be served from Odin's MCP server.
- A delegated task has lower fidelity than a native Harness session. Odin sees the worker's result and its reported events, not every internal step.
