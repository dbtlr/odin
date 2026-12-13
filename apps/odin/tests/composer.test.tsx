// @vitest-environment jsdom
import { useState } from 'react';
import { render, screen, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createAgent } from '@ui-sdk/react/agent';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { Composer } from '../src/components/chat/composer.tsx';

afterEach(cleanup);
const agent = createAgent();
test('a competing Run locks a refused draft without replacing it', async () => {
  const send = vi.fn();
  const stop = vi.fn();
  function Draft({ busy }: { readonly busy: boolean }) {
    const [draft, setDraft] = useState('');
    return (
      <Composer
        name="Mira"
        draft={draft}
        onDraft={setDraft}
        attachments={[]}
        onAttachments={() => {}}
        onSend={send}
        onStop={stop}
        active={busy ? 'thinking' : undefined}
        error={busy ? 'Another device started a Run.' : undefined}
      />
    );
  }
  const view = render(<Draft busy={false} />);
  const field = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Mira' });
  const labels = agent
    .snapshot()
    .filter((item) => !item.offPage)
    .map((item) => item.label);
  expect(labels).toContain('Message Mira');
  expect(labels).toContain('Send');
  const user = userEvent.setup();
  expect(
    (
      await agent.act({
        steps: [{ ref: 'Message Mira', action: 'setValue', args: ['My draft'] }],
      })
    ).ok,
  ).toBe(true);
  await user.click(field);
  await user.keyboard('{Enter}');
  expect(send).toHaveBeenCalledOnce();
  view.rerender(<Draft busy />);
  expect(field.value).toBe('My draft');
  expect(screen.getByText(/Mira is thinking/)).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toContain('Another device');
  await user.click(screen.getByRole('button', { name: 'Stop' }));
  expect(stop).toHaveBeenCalledOnce();
  view.rerender(<Draft busy={false} />);
  expect(field.value).toBe('My draft');
  expect(send).toHaveBeenCalledOnce();
});
