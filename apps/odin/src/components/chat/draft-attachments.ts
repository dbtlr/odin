import { chatId } from './use-threads.ts';
import {
  attachmentUrl,
  attachmentName,
  classifyAttachment,
  tooManyAttachments,
} from '@odin/core/attachments';
import type { ExchangeAttachment } from '@odin/core';

// A file the owner added to an unsent draft. Its bytes stay in the tab until sent.
export interface DraftAttachment {
  readonly key: string;
  readonly name: string;
  readonly kind: 'image' | 'text';
  readonly clientType: string;
  readonly bytes: Uint8Array<ArrayBuffer>;
}

export interface Refusal {
  readonly text: string;
  readonly name?: string;
}

// Reads and checks picked files in order. `room` is how many more the draft can hold.
export async function readPicked({
  files,
  agentName,
  room,
}: {
  readonly files: ReadonlyArray<File>;
  readonly agentName: string;
  readonly room: number;
}) {
  const accepted: Array<DraftAttachment> = [];
  const refusals: Array<Refusal> = [];
  let tooMany = false;
  for (const file of files) {
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch {
      // The file moved or vanished after it was picked. Refuse it and read on.
      refusals.push({
        text: `${file.name} couldn't be read. Attach it again.`,
        name: attachmentName(file.name),
      });
      continue;
    }
    const checked = classifyAttachment(file.name, bytes, agentName);
    if (!checked.ok) {
      refusals.push({ text: checked.reason, name: attachmentName(file.name) });
    } else if (accepted.length >= room) {
      tooMany = true;
    } else {
      accepted.push({
        key: chatId(),
        name: checked.name,
        kind: checked.kind,
        clientType: file.type,
        bytes,
      });
    }
  }
  if (tooMany) {
    refusals.push({ text: tooManyAttachments });
  }
  return { accepted, refusals };
}

function base64(bytes: Uint8Array) {
  let binary = '';
  for (let start = 0; start < bytes.length; start += 0x80_00) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x80_00));
  }
  return btoa(binary);
}

interface AttachmentPart {
  readonly type: 'image' | 'document';
  readonly source:
    | { readonly type: 'data'; readonly value: string; readonly mimeType: string }
    | { readonly type: 'url'; readonly value: string };
  readonly metadata: { readonly name: string };
}
export type MessageContent =
  | string
  | ReadonlyArray<{ readonly type: 'text'; readonly content: string } | AttachmentPart>;

function withText(text: string, parts: ReadonlyArray<AttachmentPart>): MessageContent {
  if (!parts.length) {
    return text;
  }
  return text ? [{ type: 'text', content: text }, ...parts] : parts;
}

// The newest user message's content (docs/thread-store.md, "A chat message").
export function draftContent(text: string, attachments: ReadonlyArray<DraftAttachment>) {
  return withText(
    text,
    attachments.map(({ kind, name, bytes, clientType }) => ({
      type: kind === 'image' ? 'image' : 'document',
      source: {
        type: 'data',
        value: base64(bytes),
        mimeType: kind === 'image' ? clientType || 'application/octet-stream' : 'text/plain',
      },
      metadata: { name },
    })),
  );
}

// Send again names stored attachments by their read route, without their bytes.
export function storedContent(text: string, attachments: ReadonlyArray<ExchangeAttachment>) {
  return withText(
    text,
    attachments.map(({ id, name, contentType }) => ({
      type: contentType.startsWith('image/') ? 'image' : 'document',
      source: { type: 'url', value: attachmentUrl(id) },
      metadata: { name },
    })),
  );
}
