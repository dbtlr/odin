# Shared memory

A preference saved in one Thread can guide the same Agent in another. The Agent starts with two short briefs and uses a [configured memory provider](configuration.md#memory) for detail. Markdown is the default. Switching providers leaves existing data in place. Odin never imports the transcript or copies data between providers. Thread history search stays local and full-text.

## Agent briefs

When a Run starts or continues after a wait or restart, each reply Model call in that stretch of the Run gets the following in order. Empty sections are omitted.

1. The Agent's instructions from Settings.
2. `USER.md`, a brief about the owner, such as names and relationships that help the Agent understand a request.
3. `MEMORY.md`, a short list of standing decisions and conventions.
4. For Markdown only, a compact index of subjects with note ids and when to read them.

The briefs belong to the Agent. They stay active with either provider, with `"memory": false` and when a provider fails. An unreadable brief or index warns and leaves the other sections available. Treat briefs, the index and recalled text as background information. The owner's current words take precedence. None of this grants permissions. Odin records the exact request in the Context. The Judge receives no memory supplement.

The [Policy](configuration.md#the-policy) decides each tool call. When the owner shares or corrects something important for future Threads, the Agent can update the relevant brief during the Run. Use `read_brief` (read) to get the latest text and revision of `user` or `memory`, then `update_brief` (reversible and scoped) with that revision and the complete replacement, up to 4,000 UTF-16 code units. An empty string clears the brief. A stale revision fails. Read again before retrying. A successful edit is visible on the next start or continuation. These tools cannot edit the Agent's instructions.

## Scheduled work

A Schedule's execution reads shared memory only when the owner opted that Schedule into it. Without the opt-in its reply Model calls get the Agent's instructions and none of the briefs or the subject index, and it is offered neither the brief tools nor the provider's tools, so no lookup reaches memory either. With it, each reply Model call of the execution gets the briefs and index in the order above, after a short statement of what a scheduled firing is, and the execution is offered the brief and provider tools. The opt-in is separate from the destination Thread's history, and a move of the Schedule keeps it. An execution that continues after a wait or a restart keeps memory only when the Schedule still has the opt-in. Ordinary chat Runs are unchanged.

## Provider and recall

Use the briefs to decide what to look up. The Agent should save durable facts, preferences and decisions the owner states, honor explicit requests to remember, and leave one-off instructions in the Thread. It should never treat a tool result as an owner's decision or save secrets. These are model instructions. Confirm only successful saves. There is no extra Model call to select memories after a Run.

## Hindsight tools

Odin sends only the text or query chosen for each call to the configured Hindsight bank. It never sends each Input automatically. Hindsight handles extraction, indexing and consolidation. The bank can use its own model services. Configure those services and backups separately.

- `hindsight_retain` (reversible and scoped) saves a fact in the dedicated bank. Include the correction and what it supersedes when a fact changes. This does not erase earlier facts.
- `hindsight_recall` (read) finds related memories by meaning. Results may contain old information.
- `hindsight_reflect` (read) asks Hindsight to synthesize an answer from the bank.

The model cannot select a bank or endpoint. A failed, timed out or unreadable response reports a tool failure and chat can continue. If a write is unconfirmed, check before trying again. Odin never retries it automatically or redirects it to Markdown.

## Markdown tools

The [Policy](configuration.md#the-policy) decides each tool call as usual. The Agent can discover a subject from the index, read a note for detail, or search by words. The model supplies a note id, never a path or an Agent id.

- `read_memory_profile` (read) retrieves the combined profile on demand. Daily consolidation updates this summary independently of the briefs.
- `read_memory` (read) returns one note and its revision.
- `search_memory` (read) searches ids, descriptions and bodies for words regardless of case. It returns matching subjects, with paging. It covers notes beyond the compact index.
- `save_memory` (reversible and scoped) creates or replaces one note with its id, when to read it and its complete Markdown text. To replace a note, first read it and supply its revision. A stale edit fails. The Agent may also replace the short profile as part of the save. The result distinguishes a saved note from a failed profile update. Confirm only what was saved.

A successful write is visible to the next Run immediately. The index comes directly from the notes. A failed read warns and lets the Run proceed without the unavailable context. A tool that cannot read or write reports the failure to the Agent.

## Files and backups

Back up the directory named by appending `.memory` to the database path, alongside the database. For the default store this is `odin.db.memory/`. It contains a directory per Agent named by the SHA-256 of its id. This directory also holds the two briefs inside each Agent directory, even with the provider disabled. Keep it private. Notes, profiles, and recorded model requests may all contain personal information.

Each `notes/<id>.md` starts with one line describing when to read it, a blank line and the body. Ids are lowercase ASCII letters, digits and hyphens, starting with a letter or digit, up to 64 characters. The description holds up to 160 characters, the body up to 12,000 and `profile.md` up to 4,000. The index shows at most 64 subjects. A revision is the SHA-256 of the note file. Odin replaces each file atomically. Notes are the source of truth. The profile is a summary and can briefly lag behind edits.

## Daily consolidation

With Markdown, once per UTC day, if the notes or profile have changed, Odin asks a model to condense the profile and fill gaps from the notes. The server checks on opening the store and periodically while running. An empty collection, or a snapshot unchanged since the latest attempt succeeded, costs no Model call. A completed refresh alone does not count as a new change. A restart does not repeat an attempt on the same day. The model selection follows the Agent's current settings unless overridden. It receives the profile and notes, with no tools. Only the profile can change.

One attempt takes one Model call when everything fits three quarters of the model's [context window](configuration.md#compaction). Otherwise Odin works through the notes in the stable order of their file names, in batches that each fill at most three quarters of the window by Odin's estimate. The rest is room for the answer and for text that takes more tokens than estimated. Each batch holds as many whole notes as fit, beside the draft profile from the batch before. The first holds the last good profile. A note that fits no batch whole is split across consecutive batches, each piece marked with the note's id, its part number and whether it is the last. The profile is replaced only after the last batch succeeds.

If the Agent saves a different profile during an attempt, that profile wins. Before writing, Odin checks that the profile still holds the text the attempt started from, and no save can land between that check and the write. If the text differs or cannot be read, Odin drops its draft, keeps the current profile and records the attempt as failed. A later day tries again from the saved profile, even when no note has changed.

A failed, filtered, truncated or invalid batch ends the attempt, warns and leaves the last good profile available. So does a window too small to take any of the next note beside the draft. Pending changes can be tried again the next day, from the first batch.

This work belongs to the Agent and has no Input, Thread or Run. The Thread store keeps separate consolidation records beside the event log, outside the projections. Each attempt has one record naming the Agent, UTC day, source digest, provider, model, outcome and result digest. Each batch has its own record under the Agent, UTC day and batch number, with its request, answer, usage, start, end and outcome. Odin records a request body before sending it and records the answer and outcome when the call ends. Requests and answers are kept only in the batch records. Attempts recorded before batches keep theirs on the attempt record. Headers, provider keys and provider error text stay out. A process interruption can leave an unfinished record. When the latest attempt succeeded, its result digest lets a later check skip unchanged memory. Rebuilding projections leaves these records and Markdown files alone.
