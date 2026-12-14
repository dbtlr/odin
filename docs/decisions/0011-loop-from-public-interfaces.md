---
type: adr
title: ADR-0011 - Odin builds its tool loop on TanStack AI's public interfaces
description: Odin extends TanStack AI through its public interfaces where that is cheap and writes its own code where it is not. It uses no private interface and carries no patch of the library.
status: proposed
created: 2026-12-14
modified: 2026-12-14
---

# ADR-0011 - Odin builds its tool loop on TanStack AI's public interfaces

## Context

Odin runs its own agent loop ([ADR-0001](0001-odin-owns-the-agent-loop.md)) on the TanStack AI core ([ADR-0002](0002-odin-owns-the-thread-store.md)). Once a Run calls tools, the loop must record each step ([ADR-0009](0009-run-steps-and-records.md)), ask the Policy about each tool call ([ADR-0003](0003-policy-decides-permissions.md)), and stop when a call must wait for the owner ([ADR-0010](0010-a-waiting-run.md)).

TanStack AI has a tool loop of its own, with hooks around each model call and each tool call. It also has its own approval protocol, in which approval is fixed for each tool when the tool is defined. Odin decides per call, from the Principal. The library gives a great deal that Odin would otherwise rebuild: model adapters, streaming, tool definitions, tools from MCP servers, lazy tool discovery, and child agents. It also ships breaking changes in minor releases.

## Decision

Odin uses TanStack AI through its public interfaces only.

- **Extend where it is cheap.** Where the library's public hooks can carry Odin's recording, its Policy, and its waiting Run, Odin attaches to the library's loop and keeps what the library gives.
- **Write Odin's own where it is not.** Where a public interface cannot carry one of those, Odin does that part itself: it makes one model call at a time through the library and runs the tools between calls.
- **No private interface, and no patch.** Odin imports nothing the library does not export, and it carries no modified copy of the library.
- **Tests guard the library's behavior.** Each behavior of the library that this choice relies on has a test in Odin's suite, so a release that changes the behavior fails the suite.

## Considered options

- **Adopt the library's approval protocol as Odin's way to wait.** Not chosen as the default. Approval is fixed per tool there, and a restart would still need a path of Odin's own. It stays available where it is the only way to pause work the library runs, such as a child agent.
- **Write the whole loop in Odin, and use the library only for model calls.** Not chosen as the default. It is the simplest to reason about, and it gives up lazy tool discovery, child agents, and the library's handling of MCP servers until Odin rebuilds them.
- **Patch the library to add what Odin needs.** Rejected. Each release would need the patch carried forward onto the library's loop.

## Consequences

- The shape of the loop follows from what the library's public hooks can do, and it can change when the library does.
- A capability Odin needs and the library lacks is first asked of the library's hooks, then written in Odin. A change to the library itself is proposed upstream and never carried locally.

## Changelog

- 2026-12-14: The three checks of TanStack AI 1.12 ran as tests that stay in the suite (`packages/core/tests/library-checks.test.ts`). (1) Holding back one tool call without a result through public hooks does not hold: a guard that skips a call gives the model a result for it, one that aborts ends the whole run with no terminal chunk and drops the result of a call that ran, and `onShouldContinue` stops the loop only after every call of the turn has a result. Only a tool handed over without an implementation is held back, for every call of that tool. (2) A multi-turn `chat()` does signal each model turn's clean end: each turn that finishes ends with its own `RUN_FINISHED` before its tools run, and a turn whose stream breaks ends its message and then reports `RUN_ERROR`, and its tool calls do not run. (3) The interrupt and resume protocol can be made durable from public exports alone: a call paused for approval continues in a fresh `chat()` from stored JSON, and `validateInterruptResumeBatch` accepts the stored binding; an approval cannot be built for a tool whose input schema comes from `toolSchema` of `@tanstack/ai-effect`. Because the first check fails, the tool phase is Odin's own: each Model call is one `chat()` offered the tools without implementations, and Odin runs each tool call between Model calls, recording it step by step. The library still runs each Model call: the adapter, streaming, the conversion of messages and tool schemas, and the assembly of tool calls. Lazy tool discovery, child agents, the library's MCP lifecycle and its approval protocol stay unused until Odin needs them.
- 2026-12-14: A fourth library behavior shapes the loop, checked in `packages/core/tests/library-checks.test.ts`: `chat()` takes a tool result in its input as the answer to a later tool call with the same id. It feeds that result back and calls the model again inside the same `chat()`, so a model that reuses a tool call id, as a provider that numbers each response's calls from zero does, would be sent a stale result that no tool produced for it and that the Policy never decided. Odin therefore gives each tool call an id of its own, random, when the reply is recorded, and uses only that id in its records and in every later Context; the provider's id stays in the Model call's record of the response. `chat()` also answers a call to a tool it was not offered with an error result, and when that was the reply's only call it called the model again. So each Model call is one `chat()` limited to one model turn with `agentLoopStrategy: maxIterations(1)`, and a library check shows that `chat()` then makes no second model request after it answers a call itself: it sends its result and closes with a `RUN_FINISHED` marked `loopStopped`. Odin drops both, answers every call itself, and so records a call to an unknown tool as `failed` and goes on. As a guard against a library that goes on anyway, any other chunk after a Model call has finished fails the Run with a reason that says the library answered a tool call on its own, and nothing from it is recorded.
