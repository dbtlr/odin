# Odin’s architecture constraints

## Who runs the work

Odin owns the agent loop, the Thread store, and recovery on one host. Only one server process may run against a store. A second process could mistake live work for interrupted work, so a server claims the store before it opens it, and a second server is refused.

A Harness may take a bounded task, never control of a Thread. Reach other machines through named tools subject to Policy. Otherwise another runtime could act outside Odin’s decisions and records.

Checks: [one server per store](../apps/odin/tests/one-server.test.ts), [the claim](../packages/core/tests/server-claim.test.ts).

## Who may act

Before a tool runs, deterministic Policy decides what the Principal behind the work may do. A model cannot grant permission. A Judge or a tool’s own check can require an Approval, never weaken a restriction.

An Approval covers one call. It does not transfer the owner’s authority to the Run. When the Run continues, it keeps its original Principal. If the Policy denies the call when Odin resumes it, approval does not override the denial.

Only the scheduler can use a Schedule’s advance approval, once per firing for the exact action and version approved. The Agent cannot borrow it.

A Caller’s key says which Caller is calling. It limits that Caller to the tools the owner granted, and the Policy still decides each direct call. A Request is different: the grant to send one lets the Caller have the Agent’s answer, drawn from everything the Agent may read. Its Run acts as the Caller, never as the owner, and its text gives no permission. A credential decides who may act, never a device or a network path. The owner’s login opens everything as the owner, from any browser. A Caller’s key opens only `/mcp`, with what the owner granted. Neither stands in for the other. Every route refuses a request without the credential it needs, unless it is named as open, and an open route shows nothing of the owner’s. The owner decides what each Caller gets when it connects and can change it later. No file, default or proxy rule decides it for them. Without a password Odin serves only its own host, and whoever reaches it there acts as the owner.

Checks: [Policy changes](../packages/core/tests/policy-loop.test.ts), [waiting Runs](../packages/core/tests/waiting-run.test.ts), [scheduled calls](../packages/core/tests/scheduler-approval.test.ts).

## What survives

A client observes a Run. Disconnecting does not stop it. A wait for the owner can outlast the server process without losing the work or forcing an answer.

Keep the original history and the evidence needed to explain each action. Compaction changes what the model sees next, not what happened. A recorded Context shows what Odin prepared, not whether it sent the request. It grants no right to reuse that information.

The event log must remain readable and sufficient to rebuild every projection without repeating an action. Recovery continues from recorded progress. It never automatically repeats a write whose outcome is unknown.

Checks: [disconnects](../apps/odin/tests/chat-route.test.ts), [recorded Context](../packages/core/tests/run-records.test.ts), [recovery](../packages/core/tests/recovery.test.ts).

## Where results go

A Schedule owns its execution. A destination Thread receives the report. Choosing a destination grants no access to its history. A busy Thread delays delivery alone, and retrying delivery never repeats the work.

Checks: [access](../packages/core/tests/scheduler-agent.test.ts), [delivery](../packages/core/tests/scheduler-direct.test.ts).
