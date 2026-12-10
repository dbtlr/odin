---
type: adr
title: ADR-0002 - Odin owns the Thread store on the stable TanStack AI core
description: Odin uses the stable TanStack AI core as a library for model calls, tools, and MCP, and owns its own store of Agents, Threads, Inputs, Runs, and events. It does not adopt @tanstack/ai-harness as its runtime.
status: proposed
created: 2026-12-10
modified: 2026-12-10
---

# ADR-0002 - Odin owns the Thread store on the stable TanStack AI core

## Context

[ADR-0001](0001-odin-owns-the-agent-loop.md) makes the agent loop Odin's own. The loop needs a model layer that is not tied to one provider, and a durable record of Agents, Threads, Inputs, Runs, and events. A Run must continue when no client is attached, park on an Approval for hours, and survive a restart.

TanStack AI offers two layers. The stable core (`@tanstack/ai` 1.x) provides the chat loop, tool calling, provider adapters, an MCP client and server, an Effect binding, and adapters that drive coding Harnesses. The experimental `@tanstack/ai-harness` (0.x) adds a session runtime on top: a session log for each thread, ownership of a thread by one server, crash retry, and workers.

## Decision

Odin depends on the stable TanStack AI core as a library. Odin owns the store of Agents, Threads, Inputs, Runs, and events, together with crash recovery, the Input queue, and Schedules. Odin does not adopt `@tanstack/ai-harness`.

## Considered options

- **Adopt `@tanstack/ai-harness` as the session runtime.** Rejected. At the time of this decision it shipped only an in-memory log store, so the durable storage would be written either way. Its schedules were one-shot, so recurring Schedules would be written either way. Its documentation said a minor release could change the API. The layer it would own is the layer Odin exists to build.
- **Vercel eve.** Rejected. It is a complete framework that defines an agent as a directory, and it has no Effect integration. Adopting it replaces Odin's runtime.
- **Vercel AI SDK as the model layer.** Rejected as the first choice. It has no Effect binding, and its durable agent requires a separate workflow runtime. It remains the fallback if the TanStack AI core has to be replaced.

## Consequences

- Crash recovery, Run ownership, and the Input queue are Odin's to build and test.
- Types from TanStack AI stay at the edge of the runtime. Odin's stored events use Odin's own types, so a change in the library does not change stored data.
- Moving to `@tanstack/ai-harness` later would discard Odin's store. That move needs a record that supersedes this one.
