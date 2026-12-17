# Odin Glossary

Odin is a self-hosted server that hosts persistent Agents. This glossary is the domain model: the terms every plan, document, and module name must use.

## Language

### Hosting

**Odin**:
The server that hosts Agents and owns their Threads, Policy, and Connections. Write "the Odin server" where the Agent of the same name could be meant.
_Avoid_: System (sibling projects use it for a machine), platform, instance

**Agent**:
A persistent identity hosted by Odin, with its own instructions, model selection, memory, and grants.
_Avoid_: Bot, assistant, profile

**Handspike Agent**:
The per-machine daemon of the separate Handspike system. It is never an Agent in Odin's sense, so the name is always written in full.
_Avoid_: Agent (unqualified), node agent

**Harness**:
An external coding agent program, such as Claude Code or Codex, that Odin delegates a task to as a worker.
_Avoid_: Engine, runtime, backend

### Work

**Thread**:
One line of work for one Agent, bound to one Workspace. An Agent's Threads run at the same time and share its memory.
_Avoid_: Conversation, chat, session

**Topic**:
A subject the owner uses to group one Agent's Threads. Each Thread belongs to one Topic or is **Unfiled**. The owner can pin a Thread to keep it handy across moves. Filing and pinning leave the Thread's Workspace and the Agent's access unchanged.

**Settled**:
The state of a Thread that has left the owner's list and stays reachable. The owner can settle a Thread by hand. An unpinned Thread settles itself when the Run that waited for the owner’s answer to an Approval completes successfully. A denial counts as an answer. A settled Thread keeps its Topic, its pin, and its history, and it returns to the list when the owner returns it, a new Input arrives, or a Schedule delivers a report.
_Avoid_: Archived, closed, done, resolved

**Workspace**:
A directory on Odin's host together with the secrets, tools, and Connections that a Thread bound to it may use.
_Avoid_: Project, repo, checkout

**Input**:
What starts a Run. Its kinds are a chat message, a Request, a Schedule firing that starts an execution, and a Trigger event. The owner's answer to an Approval continues a Run and is not an Input.
_Avoid_: Message, event, prompt

**Attachment**:
An image or a text file that the owner sends with a chat Input. It belongs to that Input and stays with its Thread, and the Agent can reopen it by reference after it leaves Context.
_Avoid_: Upload, file, media

**Run**:
Work started by one Input in a Thread or a Schedule’s private execution history. The scheduler can run a fixed action directly, without invoking the Agent. A Run that needs the owner's answer is waiting, not ended, and it continues when the answer comes.
_Avoid_: Turn, job, task

**Model call**:
One request that Odin sends to a model, with the response to it. A Run that calls the Agent can make several. A direct tool report needs none.
_Avoid_: Completion, generation, LLM call

**Context**:
Exactly what one Model call was sent. For a reply, that includes the Agent’s instructions, permitted briefs, memory and history, and the tools offered. For Compaction, it includes the instructions, any previous working brief and the newly covered history. For a Judge's verdict, that is the Judge's instructions, the one call it reads, the Principal, the permitted owner chat messages with each Attachment named, and any approved action in scope for a Schedule. For daily memory consolidation, it includes the instructions, profile and source notes.
_Avoid_: Prompt, window, payload

**Compaction**:
A point in a Thread's history where a summary stands in for everything before it in later Contexts. The history itself keeps every entry. This Thread’s summary is its working brief, separate from the Agent’s shared memory briefs.
_Avoid_: Truncation, pruning, summarization

### Permission

**Principal**:
Who is behind an Input, a Schedule firing or an action on a Run: the owner in chat, a Caller, a Schedule, or a Trigger. The owner is the Principal who stops a Run or answers an Approval.
_Avoid_: User, actor, identity

**Tool class**:
The risk level assigned to a tool: read, reversible and scoped, or consequential.
_Avoid_: Tier, permission level, risk

**Policy**:
The deterministic rule that maps a Principal, a tool and its Tool class, and a Workspace to allow, review, ask, or deny.
_Avoid_: Permissions, rules, guardrails

**Judge**:
The model that reads a tool call the Policy marks review. It lets the call run or raises it to an ask, and it can do nothing else.
_Avoid_: Reviewer, classifier, guard

**Approval**:
The owner's decision on one call that the Policy, Judge or a tool's check raised to ask. The work waits for the owner’s answer. A call that creates or changes a Schedule can propose several grants for one decision.
_Avoid_: Escalation, permission request, prompt

### Reach

**Caller**:
A party outside Odin, such as a coding session in another project, that has completed Pairing and makes Requests. A Caller is never a Workspace.
_Avoid_: Client, paired Workspace, requester

**Request**:
A call that a Caller makes to Odin, which opens a Thread under that Caller's Principal.
_Avoid_: Ask, ticket, message

**Pairing**:
The one-time exchange that gives a Caller a key bound to its Principal.
_Avoid_: Registration, login, enrollment

**Connection**:
A configured external MCP server that an Agent or a Workspace may use.
_Avoid_: Integration, plugin, MCP (as a noun for one server)

**Schedule**:
A recurring rule that runs work under its own Principal and keeps private execution history. Its destination Thread receives reports.
_Avoid_: Cron, job, routine

**Firing**:
One occurrence due under a Schedule’s rule. A skipped firing has no execution.

**Execution**:
The work Odin starts for one firing. It has one private Run, which can invoke a fixed action, the Agent or both. Its execution record belongs to the Schedule’s private execution history.

**Report**:
The result of an execution intended for its destination Thread. Once delivered it becomes a Thread history entry. Delivery starts no Run.

**Advance approval**:
The owner's permission for the scheduler to invoke one fixed, versioned tool call once per firing of a particular Schedule.

**Trigger**:
A subscription that turns external events into Inputs.
_Avoid_: Webhook, hook, listener
