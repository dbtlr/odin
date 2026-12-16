# Shared memory

A preference saved in one Thread can guide the same Agent in another. On new installations and upgrades, Odin enables Markdown memory beside the Thread store. To disable it, set `"memory": false` in the [configuration](configuration.md#memory) and restart. Existing history stays searchable. Odin does not import it into notes. Disabling memory leaves the files and previous records intact and stops loading, offering memory tools and consolidating.

## Provider and recall

Odin binds a provider to the hosted Agent's immutable id ([ADR-0007](decisions/0007-agent-settings.md)). A provider supplies initial context and tools for that Agent. The Markdown provider also maintains a profile in the background. The layout and tools here describe Markdown. Another provider can supply its own.

When a Run starts or continues after a wait or restart, Odin loads a short profile and a subject index. Each index entry gives a note id and when to read it. They travel with the Agent's instructions to each reply Model call in that stretch of the Run. Treat recalled text as background information. The owner's current words take precedence. Memory grants no permissions. The exact request remains in the recorded Context. The Judge gets no memory supplement. The transcript and Thread history search stay unchanged.

The Agent should save durable facts, preferences and decisions the owner states, honor explicit requests to remember, and leave one-off instructions in the Thread. It should never treat a tool result as an owner's decision or save secrets. These are model instructions. A save happens only when the tool succeeds. There is no extra Model call to select memories after a Run.

## Markdown tools

The [Policy](configuration.md#the-policy) decides each tool call as usual. The Agent can discover a subject from the index, read a note for detail, or search by words. The model supplies a note id, never a path or an Agent id.

- `read_memory` (read) returns one note and its revision.
- `search_memory` (read) searches ids, descriptions and bodies for words regardless of case. It returns matching subjects, with paging. It covers notes beyond the compact index.
- `save_memory` (reversible and scoped) creates or replaces one note with its id, when to read it and its complete Markdown text. To replace a note, first read it and supply its revision. A stale edit fails. The Agent may also replace the short profile as part of the save. The result distinguishes a saved note from a failed profile update. Confirm only what was saved.

A successful write is visible to the next Run immediately. The index comes directly from the notes. A failed read warns and lets the Run proceed without the unavailable context. A tool that cannot read or write reports the failure to the Agent.

## Files and backups

Back up the directory named by appending `.memory` to the database path, alongside the database. For the default store this is `odin.db.memory/`. It contains a directory per Agent named by the SHA-256 of its id. Keep this private. Notes, profiles, and recorded model requests may all contain personal information.

Each `notes/<id>.md` starts with one line describing when to read it, a blank line and the body. Ids are lowercase ASCII letters, digits and hyphens, starting with a letter or digit, up to 64 characters. The description holds up to 160 characters, the body up to 12,000 and `profile.md` up to 4,000. The index shows at most 64 subjects. A revision is the SHA-256 of the note file. Odin replaces each file atomically. Notes are the source of truth. The profile is a summary and can briefly lag behind edits.

## Daily consolidation

Once per UTC day, if memory has changed, Odin asks a model to condense the profile and fill gaps from the notes. The server checks on opening the store and periodically while running. An empty collection or an unchanged snapshot costs no Model call. A completed refresh alone does not count as a new change. A restart does not repeat an attempt on the same day. The model selection follows the Agent's current settings unless overridden. It receives the profile and notes, with no tools. Only the profile can change. A failed call or invalid answer warns and leaves the last good profile available. Pending changes can be tried again the next day.

This work belongs to the Agent and has no Input, Thread or Run. The Thread store keeps separate consolidation records beside the event log, outside the projections. Each attempt names the Agent, UTC day, source digest, provider and model. Odin records the request body before sending it and records the answer and outcome when the call ends. Headers and provider keys stay out. A process interruption can leave an unfinished record. The successful snapshot digest lets a later check skip unchanged memory. Rebuilding projections leaves these records and Markdown files alone.
