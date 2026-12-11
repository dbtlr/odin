import { fetchServerSentEvents, useChat } from '@tanstack/ai-react';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { Option, Schema } from 'effect';
import { useState } from 'react';
import type { SubmitEvent } from 'react';

const ChatSearch = Schema.Struct({ thread: Schema.optional(Schema.NonEmptyString) });
const decodeChatSearch = Schema.decodeUnknownOption(ChatSearch);

export const Route = createFileRoute('/chat')({
  // A search that does not name a Thread as text opens a new Thread.
  validateSearch: (search: unknown): typeof ChatSearch.Type =>
    Option.getOrElse(decodeChatSearch(search), () => ({})),
  // A new chat names its Thread in the URL, so a reload opens the same Thread.
  beforeLoad: ({ search }) => {
    if (search.thread === undefined) {
      // oxlint-disable-next-line typescript/only-throw-error -- TanStack Router redirects by throwing.
      throw redirect({ to: '/chat', search: { thread: crypto.randomUUID() }, replace: true });
    }
  },
  component: Chat,
});

// Stop posts the Run to the cancel route (docs/thread-store.md, "Stopping a Run").
const connection = fetchServerSentEvents('/api/chat', { cancelUrl: '/api/chat/cancel' });

/**
 * A bare page for the Thread its URL names. It loads the Thread's stored
 * messages, follows a Run still in progress, sends one message at a time,
 * shows the streamed reply, and stops a Run while it is still going.
 */
function Chat() {
  const threadId = Route.useSearch().thread ?? '';
  const { messages, sendMessage, stop, isLoading, error } = useChat({
    connection,
    threadId,
    persistence: true,
  });
  const [draft, setDraft] = useState('');

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = draft.trim();
    if (text === '' || isLoading) {
      return;
    }
    setDraft('');
    void sendMessage(text);
  }

  return (
    <main>
      <h1>Chat</h1>
      <ol>
        {messages.map((message) => (
          <li key={message.id}>
            <strong>{message.role}: </strong>
            {message.parts.map((part) => (part.type === 'text' ? part.content : '')).join('')}
          </li>
        ))}
      </ol>
      {error === undefined ? null : <p role="alert">{error.message}</p>}
      <form onSubmit={submit}>
        <input
          aria-label="Message"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        {/* Distinct keys make React replace the button. Reusing it would turn
            the click that pressed Stop into a submit that sends the draft. */}
        {isLoading ? (
          <button key="stop" type="button" onClick={stop}>
            Stop
          </button>
        ) : (
          <button key="send" type="submit">
            Send
          </button>
        )}
      </form>
    </main>
  );
}
