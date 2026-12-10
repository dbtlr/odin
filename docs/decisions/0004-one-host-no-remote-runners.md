---
type: adr
title: ADR-0004 - One host, no remote runners
description: The Odin server runs on one host, and every Workspace is a directory on that host. Odin has no runner processes on other machines. It reaches other machines through named tools.
status: proposed
created: 2026-12-10
modified: 2026-12-10
---

# ADR-0004 - One host, no remote runners

## Context

A Thread is bound to a Workspace, and a Workspace is a directory with secrets and tools. A Run therefore executes in a specific place. Odin also operates a fleet of machines, so some of its work has effects on machines other than its own.

A separate system, Handspike, is being built to act on fleet machines. It has a hub and a Handspike Agent on each machine.

## Decision

The Odin server runs on one host. Every Workspace is a directory on that host. Odin has no runner processes on other machines.

Odin reaches another machine through a named tool that has a Tool class, never by executing a Run there. The first such tools use SSH. Handspike's hub is expected to replace them.

The host, the bind address, the network exposure, and the sandbox mechanism are configuration. None of them is fixed in code.

## Considered options

- **A server with a runner on each machine, so a Thread can work on any machine's disk.** Rejected. It builds a second hub-and-agent system beside Handspike, and it spreads the sandbox, the secrets, and the Thread store across machines.

## Consequences

- The sandbox, the secrets, and the Thread store are on one machine, which keeps the boundary set by [ADR-0003](0003-policy-decides-permissions.md) in one place.
- Odin never executes a Run against a directory on another machine. It acts on that machine only through a named tool.
- Moving Odin to a different host, or to a different operating system, is a change of configuration and of the sandbox provider.
