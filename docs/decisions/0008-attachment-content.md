---
type: adr
title: ADR-0008 - Attachment bytes are stored content, outside the event log
description: The Thread store keeps each attachment's bytes once, in a content table in the same database file. Events name an attachment by its content hash. The content table is not a projection.
status: proposed
created: 2026-12-13
modified: 2026-12-17
---

# ADR-0008 - Attachment bytes are stored content, outside the event log

## Context

The owner can attach images and text files to a chat Input. An image can be up to 5 MB. The receiving Run needs the originals even after a restart. On later Runs the Agent can [reopen them by reference](../thread-store.md#reading-an-attachment-again), including after Compaction, so the store keeps them for good.

[ADR-0005](0005-replayable-event-log.md) keeps every event and rebuilds every projection from the log. An event that carried the bytes, as base64 the way an uploaded avatar does today, would make the log self-contained. But the log is read in full on every rebuild of the projections, base64 adds a third to the size, and the projection that serves the transcript would hold a second copy.

## Decision

The Thread store keeps attachment bytes in a content table in its own SQLite database file. A row holds the bytes once, keyed by the SHA-256 hash of the bytes, with the content type the server checked. The row is written in the same transaction as the event that first names it, so an Input and its attachments commit or roll back together.

- An event names an attachment by its hash, together with the file name the Input gave it and the content type and size the server checked. The log holds no bytes.
- The content table is not a projection. It is never cleared or rebuilt. Rebuilding the projections reads the log alone, and the rebuilt projections name the same hashes.
- The store never deletes a row. An attachment stays as long as the event that names it, which is for good.
- Equal bytes are stored once, whichever Inputs and Threads name them.

## Considered options

- **Bytes inline in the event, as base64.** Rejected. It follows the avatar precedent and keeps the log self-contained, but every rebuild and upgrade decodes megabytes, the transcript projection keeps a second copy, and base64 inflates both.
- **Files in a directory beside the database.** Rejected. It keeps the database small, but the store stops being one file to back up, and a file write cannot share the Input's transaction, so a crash can leave an Input with no bytes or bytes with no Input.

## Consequences

- The log alone no longer reconstructs a Thread: a backup or copy of the store must keep the whole database file, which it already does because the store is one file.
- A test checks that a rebuild leaves the content table alone and that the rebuilt projections name the same hashes.
- The database grows with every attachment and never shrinks. Pruning attachments, if it is ever needed, is a new decision, because removing bytes would break later reads and recorded Contexts.

## Changelog

- 2026-12-17 — Later Runs use references for images and text files over 8 KiB to keep repeated uploads from consuming the model’s window.
