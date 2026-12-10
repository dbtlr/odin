import { fetchServerSentEvents, useChat } from '@tanstack/ai-react';
import { createFileRoute } from '@tanstack/react-router';
import { useState } from 'react';
import type { SubmitEvent } from 'react';

export const Route = createFileRoute('/chat')({
  component: Chat,
});

const connection = fetchServerSentEvents('/api/chat');

/** A bare page that sends one message at a time and shows the streamed reply. */
function Chat() {
  // One page load is one Thread: the page cannot load a stored Thread's history yet.
  const [threadId] = useState(() => crypto.randomUUID());
  const { messages, sendMessage, isLoading, error } = useChat({ connection, threadId });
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
        <button type="submit" disabled={isLoading}>
          Send
        </button>
      </form>
    </main>
  );
}
