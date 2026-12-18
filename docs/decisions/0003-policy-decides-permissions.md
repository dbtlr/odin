---
type: adr
title: ADR-0003 - Policy decides permissions
description: A deterministic Policy maps the Principal, the tool and its Tool class, and the Workspace to allow, review, ask, or deny. A Judge can raise a reviewed call to an ask and can never grant one. A tool's own deterministic check of the Thread store can raise its call to an ask and lower nothing. Work inside a Workspace's sandbox never asks.
status: proposed
created: 2026-12-10
modified: 2026-12-18
---

# ADR-0003 - Policy decides permissions

## Context

Odin acts with nobody present. A Run can be started by a Request from a Caller, by a Schedule, or by a Trigger that carries an external event. The text of a Request or an event is written by another agent or system, so Odin must treat it as untrusted. So must it treat what a tool returns.

Some actions should happen without asking, and some should wait for the owner. Something has to decide which is which for each action.

An Approval protects only while the owner reads it. An owner who is asked for every write stops reading and approves by habit, so asks must be rare enough to stay meaningful.

## Decision

A deterministic Policy decides. Every Input and every Schedule firing carries a Principal, including a firing that invokes a tool directly. Every tool has a Tool class. The Policy maps the Principal, the tool and its Tool class, and the Workspace to one of four outcomes. It never reads a request, a tool call's arguments, or a reply.

| Outcome | Effect                                                                                                                                |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| allow   | The call runs. Nobody is asked and nothing is judged.                                                                                 |
| review  | A Judge reads the call. It lets the call run, or raises it to an ask with a reason.                                                   |
| ask     | Unless covered by exact advance approval under ADR-0012, the work waits for the owner’s Approval ([ADR-0010](0010-a-waiting-run.md)). |
| deny    | The call is refused, with a reason the model can read.                                                                                |

- **A model can only escalate.** The Judge may raise a reviewed call to an ask. No model can turn ask or deny into allow, and the model that runs the Thread has no way to change any outcome.
- **The Judge reads only what the owner and the call say.** It is sent the tool's name, description and Tool class, the exact arguments, the Principal, and the owner's own chat messages in scope. For a Schedule this includes only owner chat within its permitted history snapshot. The Judge can also see the owner-approved scope of that Schedule’s fixed action. It is never sent a tool's result, the Agent's replies, or text from a Caller or a Trigger. A Judge that fails, times out, or gives an answer Odin cannot read asks.
- **The table is the boundary.** The Judge keeps asks rare; it is not what keeps an untrusted Principal from acting. A Principal whose text Odin does not trust gets neither allow nor review for a write by default.
- **A rule matches three things:** a Principal, as a kind or as one named Principal; a Tool class or one named tool; and a Workspace. On each column a name is more specific than a kind or a Tool class, which is more specific than any. A rule is more specific than another only when it is at least as specific on every column and more specific on one; otherwise the two rules tie. The most specific rule wins, and a tie takes the stricter outcome, in the order deny, ask, review, allow. The default rows rank below every rule in the table. Until Workspaces exist, a rule matches any Workspace.
- **Default rows.** The owner in chat: read is allowed, reversible and scoped is allowed, consequential is reviewed. For a Schedule, allow reads, review reversible and scoped calls, and ask for consequential calls. For any other Principal without a row, allow reads and ask for everything else. A rule that Odin cannot read is reported in a warning at start, and the readable rules still apply. While any rule is unreadable, no call other than a read runs without asking: an outcome of allow or review becomes ask, and deny stays deny.
- **Advance approval belongs to the scheduler.** Under [ADR-0012](0012-schedule-execution-and-delivery.md), the owner may satisfy the general prompt in advance for an exact fixed call. The scheduler checks the binding separately from the Policy table. It gives the Agent no permission. The exact approval covers the Schedule default for that action. A deny still blocks execution. An explicit ask, an unreadable rule that requires an ask, a tool’s own check or a Judge’s escalation still requires the owner. Whenever a direct call still requires review and has no Judge, raise it to ask. This applies to both an explicit review rule and a default review without matching advance approval.
- **The sandbox is the Agent's.** The Policy decides which Principals may do file and shell work inside a Workspace's sandbox at all. For a Principal the Policy allows, nothing inside the sandbox asks, and nothing there can be raised to an ask. Anything that reaches outside the sandbox goes through a named tool with a Tool class.
- **A tool can raise its own call.** A tool Odin defines may carry a check that raises its call to an ask. The check is code, not a model: it reads the call's arguments and the Thread store when the call is decided, beside the Policy, so the Policy itself still reads no arguments. It never lowers an outcome. An allow or a review becomes ask, and a review it raises skips the Judge; a deny stays deny. The model that runs the Thread has no say in it. The first check protects the owner's choices: `rename_thread` asks while the owner gave the Thread its title, and `move_thread` asks while the owner chose the Thread's Topic.
- **The configuration sets up the table, and the Thread store owns it.** As with the Agent's settings ([ADR-0007](0007-agent-settings.md)), the configuration file's table is recorded when the server opens a store that holds no table, and the owner edits it from Settings after that. Odin ignores a later change to the file and warns at start that it differs. Every recorded table is kept, so every tool call's outcome names the table that gave it, and each call is decided under the table recorded when it is decided. A save is checked before it is recorded, so only the file can bring in a rule Odin cannot read. The default rows are the server's: the owner edits only the rules.

## Considered options

- **The model judges each action against written tiers, with a deny list as a backstop.** Rejected. A crafted Request or event could persuade the model to act, and the risk grows with each Caller that pairs.
- **A Policy ceiling, with the model that runs the Thread free to choose inside it.** Rejected. That model reads the untrusted text, and its choice could lower an outcome as well as raise it. The Judge differs on both counts: it is never sent a tool's result or the text of a Caller or a Trigger, and it can only add an ask. The arguments it reads were written by the model that runs the Thread, so the Judge treats them as what is being judged and never as instructions.
- **Every write asks until the owner loosens the Policy.** Rejected. It was this record's first default. An owner who is asked that often approves without reading, which removes the protection the ask was for.
- **The model that runs the Thread may raise its own call to an ask.** Rejected. It adds asks without a rule for when, and a model that is unsure what the owner meant should ask a question, not seek an Approval. A tool's check is not this option: it is a fixed rule in code, and the model cannot choose it.
- **A condition column in the Policy table, such as "ask while the owner set the title".** Rejected. The Policy would start reading a call's arguments and the Thread store, for one use, and stop being a table of Principal, tool and Workspace.
- **Refuse a call that would change an owner's choice.** Rejected. An ask still lets a change the owner agrees with happen, and it is rare, because the history tools show the Agent which choices are the owner's.

## Consequences

- The Policy is testable as a table, without a model. The Judge is tested apart from it, on a fixed set of calls.
- A call marked review can run when the Judge is wrong. Review is for actions the owner accepts running by mistake now and then; a rule that names a tool and gives ask pins that tool to ask.
- A tool that Odin defines declares its own Tool class. A tool from a Connection gets its Tool class from configuration. The server's own hint about a tool is untrusted, and a tool with no configured class is treated as consequential.
- A tool's check records what it read with the call's decision, so the record shows why the call asked. A check that depends on the store can go stale while its call waits; the tool compares the value again when the call runs and does nothing when it changed.
- Every tool call's outcome, the rule that gave it, and each Judge verdict with its reason are recorded ([ADR-0009](0009-run-steps-and-records.md)). That record is how the table and the Judge's instructions are tuned.

## Changelog

- 2026-12-14: The Policy gains the review outcome and the Judge. The strict default, under which every write asked, is replaced by default rows per Principal. A rule can name one tool. Nothing inside a sandbox asks, and the model that runs the Thread cannot raise its own call; before this, the record let it raise any allowed action to ask and did not say whether that reached sandbox work. The table lives in configuration and is recorded when it changes.
- 2026-12-14: Two points are made exact, to match what the Policy table does. How rules rank: a rule is more specific only when it is at least as specific on every column and more specific on one, otherwise the rules tie, a tie takes the stricter outcome in the order deny, ask, review, allow, and the default rows rank below every rule in the file. What an unreadable rule does: before this, the record said it fell back to read allowed and everything else asking; now it is reported in a warning at start, the readable rules still apply, and while any rule is unreadable an allow or a review for a call other than a read becomes ask, and a deny stays deny.
- 2026-12-15: A tool Odin defines may raise its own call to an ask by a deterministic check of the Thread store made when the call is decided. The check sits beside the Policy, which still reads no arguments; it never lowers an outcome, and a review it raises skips the Judge. The first check asks before `rename_thread` or `move_thread` changes a title or a Topic the owner chose. A condition column in the Policy table and an outright refusal are recorded as rejected.

- 2026-12-17 — Define Schedule defaults, constrain Judge input and distinguish advance approval from permission for an Agent call.
- 2026-12-18: The table moves from the configuration file to the Thread store, as the Agent's settings did under ADR-0007. Before this, Odin read the table from the file at every start and kept it until a restart. Now the file sets the table up once, the owner edits its rules from Settings, a later change to the file is ignored with a warning, and each call is decided under the table recorded when it is decided, not the one in force when its Run started. Rejected: keeping the file's rules in force beneath the stored ones, which gives two sources whose rules can tie, and letting the file replace the stored table at a restart, which loses the owner's edits without telling them.
