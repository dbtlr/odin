import type { ContentPart, ModelMessage } from '@tanstack/ai';
import { Effect, Option } from 'effect';
import type { AttachmentRef } from '../attachments.ts';
import { textContentType } from '../attachments.ts';
import { StoreError, ThreadStore } from './store.ts';
import type { AttachmentContent, ThreadMessage } from './store.ts';

// What the model receives for a Thread (docs/thread-store.md, "A chat
// message", step 5). Every Run builds its messages here, a first Run and a
// retry at boot alike, so a Thread's attachments reach the model the same way.

const utf8 = new TextDecoder();

/** An attribute value with the characters that would end or break it escaped. */
function attributeValue(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/** A text file as a text part that names it. */
function textFilePart(ref: AttachmentRef, content: AttachmentContent): ContentPart {
  return {
    type: 'text',
    content: `<attachment name="${attributeValue(ref.name)}">\n${utf8.decode(content.bytes)}\n</attachment>`,
  };
}

/** An image as an image part with its bytes inline. */
function imagePart(content: AttachmentContent): ContentPart {
  return {
    type: 'image',
    source: {
      type: 'data',
      value: Buffer.from(content.bytes).toString('base64'),
      mimeType: content.contentType,
    },
  };
}

/** One attachment with its stored content. */
interface StoredFile {
  readonly ref: AttachmentRef;
  readonly content: AttachmentContent;
}

/**
 * One stored message as the model sees it. A message with attachments is its
 * text, when it has any, then each text file, then each image. A reply carries
 * its tool calls, and a tool call's result names the call.
 */
function modelMessageOf(message: ThreadMessage, files: ReadonlyArray<StoredFile>): ModelMessage {
  if (message.role === 'tool') {
    return { role: 'tool', content: message.text, toolCallId: message.toolCallId ?? undefined };
  }
  if (message.toolCalls.length > 0) {
    return {
      role: message.role,
      content: message.text === '' ? null : message.text,
      toolCalls: message.toolCalls.map((call) => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: call.arguments },
      })),
    };
  }
  if (files.length === 0) {
    return { role: message.role, content: message.text };
  }
  const isText = ({ content }: StoredFile) => content.contentType === textContentType;
  return {
    role: message.role,
    content: [
      ...(message.text === '' ? [] : [{ type: 'text', content: message.text } as const]),
      ...files.flatMap((file) => (isText(file) ? [textFilePart(file.ref, file.content)] : [])),
      ...files.flatMap((file) => (isText(file) ? [] : [imagePart(file.content)])),
    ],
  };
}

/**
 * The Thread's stored messages from its context pointer on, in log order, as
 * the model receives them (ADR-0009).
 */
export function threadModelMessages(
  threadId: string,
): Effect.Effect<Array<ModelMessage>, StoreError, ThreadStore> {
  return Effect.gen(function* () {
    const store = yield* ThreadStore;
    const history = yield* store.contextMessages(threadId);
    return yield* Effect.forEach(history, (message) =>
      Effect.forEach(message.attachments, (ref) =>
        Effect.flatMap(store.attachmentContent(ref.id), (found) =>
          Option.match(found, {
            onNone: () =>
              Effect.fail(
                new StoreError({
                  message: `Thread store: the content of ${ref.name} (${ref.id}) is missing.`,
                }),
              ),
            onSome: (content): Effect.Effect<StoredFile> => Effect.succeed({ ref, content }),
          }),
        ),
      ).pipe(Effect.map((files) => modelMessageOf(message, files))),
    );
  });
}
