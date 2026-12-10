---
type: adr
title: ADR-0003 - Policy decides permissions
description: A deterministic Policy maps the Principal, the Tool class, and the Workspace to allow, ask, or deny. The model can raise an action to ask and can never grant itself more. Sandbox work that the Policy allows a Principal to do needs no Approval.
status: proposed
created: 2026-12-10
modified: 2026-12-10
---

# ADR-0003 - Policy decides permissions

## Context

Odin acts with nobody present. A Run can be started by a Request from a Caller, by a Schedule, or by a Trigger that carries an external event. The text of a Request or an event is written by another agent or system, so Odin must treat it as untrusted.

Some actions should happen without asking, and some should wait for the owner. Something has to decide which is which for each action.

## Decision

A deterministic Policy decides. Every Input carries a Principal, and every tool has a Tool class. The Policy maps the Principal, the Tool class, and the Workspace to one of three outcomes: allow, ask, or deny.

- **Ask** parks the Run and creates an Approval for the owner.
- **The model can only escalate.** It may raise an allowed action to ask. It can never turn ask or deny into allow.
- **The default is strict.** Reads are allowed and every write asks, until the owner loosens the Policy for a Principal, a Tool class, or a Workspace. Sandbox work is the one exemption.
- **The sandbox bounds what needs no Approval.** The Policy decides which Principals may do file and shell work inside a Workspace's sandbox at all. For a Principal the Policy allows, that work runs without asking, writes included. Anything that reaches outside the sandbox goes through a named tool with a Tool class.

## Considered options

- **The model judges each action against written tiers, with a deny list as a backstop.** Rejected. A crafted Request or event could persuade the model to act, and the risk grows with each Caller that pairs.
- **A Policy ceiling, with the model free to choose inside it.** Rejected. It gives the same upper bound, but it makes the outcome for a given action harder to predict and to test.

## Consequences

- The Policy is testable as a table, without a model.
- A tool that Odin defines declares its own Tool class. A tool from a Connection gets its Tool class from configuration. The server's own hint about a tool is untrusted, and a tool with no configured class is treated as consequential.
- Odin asks often at first. Fewer asks come from loosening the Policy, not from the model's judgment.
