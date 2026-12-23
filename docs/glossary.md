# Odin Glossary

This glossary defines Odin’s domain model. The [planned terms](#planned-terms) describe future capabilities, not current guarantees.

## Language

### Hosting

**Odin**:
The server that hosts Agents and owns their Threads, Policy, and Connections. Write "the Odin server" where the Agent of the same name could be meant.
_Avoid_: System (sibling projects use it for a machine), platform, instance

**Agent**:
A persistent identity hosted by Odin, with its own instructions, model selection, memory, and grants.
_Avoid_: Bot, assistant, profile

### Work

**Thread**:
One line of work for one Agent. An Agent’s Threads can run at the same time and share its memory, but each has its own history.
_Avoid_: Conversation, chat, session

**Topic**:
A subject the owner uses to group one Agent’s Threads. A Thread without a Topic is **Unfiled**.

**Settled**:
The state of a Thread that has left the owner’s active list but remains available with its history intact.
_Avoid_: Archived, closed, done, resolved

**Input**:
What starts a Run, such as a chat message or a Schedule firing that starts an execution. Answering an Approval continues an existing Run.
_Avoid_: Message, event, prompt

**Attachment**:
An image or a text file that the owner sends with a chat Input. It belongs to that Input and stays with its Thread, and the Agent can reopen it by reference after it leaves Context.
_Avoid_: Upload, file, media

**Run**:
Work started by one Input in a Thread or a Schedule’s private execution history. A Run that needs the owner’s answer is waiting, not ended.
_Avoid_: Turn, job, task

**Model call**:
One request to a model and any response Odin receives. A Run that calls the Agent can make several Model calls, while a direct tool report needs none.
_Avoid_: Completion, generation, LLM call

**Context**:
The exact request body Odin prepared for one Model call.
_Avoid_: Prompt, window, payload

**Compaction**:
The replacement of older Thread history in later Contexts with a summary called the Thread’s working brief. This brief is separate from the Agent’s shared memory.
_Avoid_: Truncation, pruning, summarization

### Permission

**Principal**:
Who is behind an Input, a Schedule firing, an action on a Run, or a Caller’s call to one of Odin’s tools. The owner answers an Approval even when the Run’s Principal is a Schedule.
_Avoid_: User, actor, identity

**Tool class**:
The risk level assigned to a tool: read, reversible and scoped, or consequential.
_Avoid_: Tier, permission level, risk

**Policy**:
The deterministic rule that maps a Principal, a tool, and its Tool class to allow, review, ask, or deny.
_Avoid_: Permissions, rules, guardrails

**Judge**:
The model that reads a tool call the Policy marks review. It lets the call run or raises it to an ask, and it can do nothing else.
_Avoid_: Reviewer, classifier, guard

**Approval**:
The owner’s decision on one tool call that requires an answer. A call that creates or changes a Schedule can propose several grants for one decision.
_Avoid_: Escalation, permission request, prompt

### Reach

**Connection**:
A configured external MCP server that provides tools to Odin.
_Avoid_: Integration, plugin, MCP (as a noun for one server)

**Schedule**:
A recurring rule that runs work under its own Principal and keeps private execution history. Its destination Thread receives reports.
_Avoid_: Cron, job, routine

**Firing**:
One occurrence due under a Schedule’s rule. A skipped firing has no execution.

**Execution**:
The work Odin starts for one firing. It has one private Run, which can invoke a fixed action, the Agent, or both.

**Report**:
The result of an execution intended for its destination Thread. A delivered report is a history entry, not an Input.

**Advance approval**:
The owner's permission for the scheduler to invoke one fixed, versioned tool call once per firing of a particular Schedule.

**Caller**:
A party outside Odin, such as a coding session in another project, that calls Odin. A Caller has no name until it completes Pairing, and Odin cannot tell one unnamed Caller from another. A Caller is never a Workspace.
_Avoid_: Client, paired Workspace, requester

### Planned terms

**Workspace**:
A directory on Odin’s host together with the secrets, tools, and Connections available to work there.
_Avoid_: Project, repo, checkout

**Harness**:
An external coding agent program, such as Claude Code or Codex, that can take a delegated task.
_Avoid_: Engine, runtime, backend

**Handspike Agent**:
The per-machine daemon of the separate Handspike system. Write the name in full to distinguish it from an Agent hosted by Odin.
_Avoid_: Agent (unqualified), node agent

**Request**:
A call that a paired Caller makes to Odin under that Caller’s Principal. An unnamed Caller’s call to one of Odin’s tools is not a Request.
_Avoid_: Ask, ticket, message

**Pairing**:
The one-time exchange that gives a Caller a name and a key bound to its Principal.
_Avoid_: Registration, login, enrollment

**Trigger**:
A subscription that turns external events into Inputs.
_Avoid_: Webhook, hook, listener
