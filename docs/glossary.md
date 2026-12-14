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
The state of a Thread that has left the owner's list and stays reachable. The owner settles a Thread, or a Thread settles itself once the owner answers what it asked and the Run that waited finishes, unless it is pinned. A settled Thread keeps its Topic, its pin, and its history, and it returns to the list when the owner returns it or a new Input arrives.
_Avoid_: Archived, closed, done, resolved

**Workspace**:
A directory on Odin's host together with the secrets, tools, and Connections that a Thread bound to it may use.
_Avoid_: Project, repo, checkout

**Input**:
Anything that makes a Thread act. Its kinds are a chat message, a Request, a Schedule firing, and a Trigger event.
_Avoid_: Message, event, prompt

**Attachment**:
An image or a text file that the owner sends with a chat Input. It belongs to that Input and stays with its Thread, and the model sees it on every later Run of the Thread.
_Avoid_: Upload, file, media

**Run**:
One execution of the agent loop, started by one Input.
_Avoid_: Turn, job, task

### Permission

**Principal**:
Who is behind an Input: the owner in chat, a Caller, a Schedule, or a Trigger.
_Avoid_: User, actor, identity

**Tool class**:
The risk level assigned to a tool: read, reversible and scoped, or consequential.
_Avoid_: Tier, permission level, risk

**Policy**:
The deterministic rule that maps a Principal, a Tool class, and a Workspace to allow, ask, or deny.
_Avoid_: Permissions, rules, guardrails

**Approval**:
A parked ask that waits for the owner's answer before its Run continues.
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
A recurring rule that produces Inputs.
_Avoid_: Cron, job, routine

**Trigger**:
A subscription that turns external events into Inputs.
_Avoid_: Webhook, hook, listener
