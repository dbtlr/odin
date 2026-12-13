// @vitest-environment jsdom
import { useState } from 'react';
import { render, screen, cleanup, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { Composer } from '../src/components/chat/composer.tsx';
import type { DraftAttachment } from '../src/components/chat/draft-attachments.ts';

const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13];
function image(name: string) {
  return new File([new Uint8Array(png)], name, { type: 'image/png' });
}
function text(name: string, body = 'gateway: OOM killed at 09:38\n') {
  return new File([body], name, { type: 'text/plain' });
}

beforeEach(() => {
  let next = 0;
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:${++next}` }));
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Draft({
  send = () => {},
  active,
}: {
  readonly send?: () => void;
  readonly active?: 'thinking';
}) {
  const [draft, setDraft] = useState('');
  const [files, setFiles] = useState<ReadonlyArray<DraftAttachment>>([]);
  return (
    <Composer
      name="Mira"
      draft={draft}
      onDraft={setDraft}
      attachments={files}
      onAttachments={setFiles}
      onSend={send}
      onStop={() => {}}
      active={active}
    />
  );
}
function picker() {
  return document.querySelector<HTMLInputElement>('input[type=file]')!;
}
const user = () => userEvent.setup({ applyAccept: false });

test('picking two files fills the tray in the order they were added', async () => {
  render(<Draft />);
  await user().upload(picker(), [image('graph.png'), text('cliproxy.log')]);
  const tray = await screen.findByRole('list', { name: 'Attachments' });
  const tiles = within(tray).getAllByRole('listitem');
  expect(tiles).toHaveLength(2);
  expect(within(tiles[0]).getByRole('img', { name: 'graph.png' })).toBeTruthy();
  expect(tiles[1].textContent).toContain('cliproxy.log');
  expect(tiles[1].textContent).toContain('Text, 29 bytes');
  expect(screen.getByRole('button', { name: 'Remove graph.png' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Remove cliproxy.log' })).toBeTruthy();
});

test('a fifth file and an unsupported file are refused with their sentences', async () => {
  render(<Draft />);
  const pick = user();
  await pick.upload(picker(), [image('a.png'), image('b.png'), text('c.txt')]);
  await pick.upload(picker(), [
    new File(['%PDF-1.7\u0000'], 'report.pdf', { type: 'application/pdf' }),
    text('d.md'),
    text('e.md'),
  ]);
  await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(2));
  const [unsupported, tooMany] = screen.getAllByRole('alert');
  expect(unsupported.textContent).toBe(
    "!report.pdf can't be attached. Mira takes images and text files.",
  );
  expect(unsupported.querySelector('.file-name')?.textContent).toBe('report.pdf');
  expect(tooMany.textContent).toBe('!A message can carry 4 attachments.');
  const tiles = within(screen.getByRole('list', { name: 'Attachments' })).getAllByRole('listitem');
  expect(tiles.map((tile) => tile.textContent?.slice(0, 4))).toEqual(['', '', 'c.tx', 'd.md']);

  await pick.click(screen.getByRole('button', { name: 'Remove d.md' }));
  expect(screen.queryByRole('alert')).toBeNull();
});

test('removing a tile moves focus to the next disc, then the previous, then the field', async () => {
  render(<Draft />);
  const pick = user();
  await pick.upload(picker(), [text('a.txt'), text('b.txt'), text('c.txt')]);
  await pick.click(await screen.findByRole('button', { name: 'Remove a.txt' }));
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Remove b.txt' }));
  await pick.click(screen.getByRole('button', { name: 'Remove c.txt' }));
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Remove b.txt' }));
  await pick.click(screen.getByRole('button', { name: 'Remove b.txt' }));
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Message Mira' }));
  expect(screen.queryByRole('list', { name: 'Attachments' })).toBeNull();
});

test('Send is live with attachments alone', async () => {
  const send = vi.fn();
  render(<Draft send={send} />);
  const sendButton = screen.getByRole<HTMLButtonElement>('button', { name: 'Send' });
  expect(sendButton.disabled).toBe(true);
  await user().upload(picker(), [image('graph.png')]);
  await waitFor(() => expect(sendButton.disabled).toBe(false));
  await user().click(sendButton);
  expect(send).toHaveBeenCalledOnce();
});

test('a running Run keeps the tiles, hides their remove discs and turns attach off', async () => {
  const view = render(<Draft />);
  await user().upload(picker(), [text('notes.txt')]);
  await screen.findByRole('button', { name: 'Remove notes.txt' });
  view.rerender(<Draft active="thinking" />);
  expect(screen.getByRole('list', { name: 'Attachments' }).textContent).toContain('notes.txt');
  expect(screen.queryByRole('button', { name: 'Remove notes.txt' })).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Attach files' }).disabled).toBe(
    true,
  );
});

test('picks that overlap keep their order and explain the files past the fourth', async () => {
  const { act } = await import('@testing-library/react');
  render(<Draft />);
  const first = [text('a.txt'), text('b.txt'), text('c.txt')];
  const gate = deferred<ArrayBuffer>();
  const bytes = await first[0].arrayBuffer();
  vi.spyOn(first[0], 'arrayBuffer').mockReturnValueOnce(gate.promise);
  const pick = user();
  await pick.upload(picker(), first);
  await pick.upload(picker(), [text('d.txt'), text('e.txt'), text('f.txt')]);
  await act(async () => gate.resolve(bytes));
  await waitFor(() =>
    expect(screen.queryAllByRole('alert').map((alert) => alert.textContent)).toEqual([
      '!A message can carry 4 attachments.',
    ]),
  );
  const tray = screen.getByRole('list', { name: 'Attachments' });
  expect(
    within(tray)
      .getAllByRole('button')
      .map((disc) => disc.getAttribute('aria-label')),
  ).toEqual(['Remove a.txt', 'Remove b.txt', 'Remove c.txt', 'Remove d.txt']);
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test('a file that cannot be read is refused and later picks still work', async () => {
  render(<Draft />);
  const broken = text('gone.txt');
  vi.spyOn(broken, 'arrayBuffer').mockRejectedValueOnce(
    new DOMException('gone', 'NotReadableError'),
  );
  const pick = user();
  await pick.upload(picker(), broken);
  await pick.upload(picker(), text('next.txt'));
  expect(await screen.findByRole('button', { name: 'Remove next.txt' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Remove gone.txt' })).toBeNull();
});

test('a file that cannot be read is named in its refusal', async () => {
  render(<Draft />);
  const broken = text('gone.txt');
  vi.spyOn(broken, 'arrayBuffer').mockRejectedValueOnce(
    new DOMException('gone', 'NotReadableError'),
  );
  await user().upload(picker(), [broken, text('kept.txt')]);
  expect((await screen.findByRole('alert')).textContent).toBe(
    "!gone.txt couldn't be read. Attach it again.",
  );
  expect(screen.getByRole('button', { name: 'Remove kept.txt' })).toBeTruthy();
});
