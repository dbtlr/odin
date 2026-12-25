import { Effect } from 'effect';

const maxBytes = 4096;

async function read(request: Request): Promise<string> {
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > maxBytes) {
      return '';
    }
    text += decoder.decode(chunk, { stream: true });
  }
  return text;
}

/**
 * The text of a request that anyone can send, for the routes that need no
 * credential. It is empty when the text cannot be read or is longer than any
 * of those routes takes, and the rest is never read.
 */
export const shortBody = (request: Request): Effect.Effect<string> =>
  Effect.promise(() => read(request).catch(() => ''));
