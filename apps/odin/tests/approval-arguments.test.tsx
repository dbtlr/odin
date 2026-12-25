// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ExchangeApproval, ThreadSummary } from '@odin/core';
import { afterEach, beforeAll, expect, test, vi } from 'vite-plus/test';
import { AnswerAction, ApprovalFold, ApprovalSlip } from '../src/components/chat/approval.tsx';
import { setupPopups } from './popup-fixture.ts';

// An Approval whose request leaves something out: the slip asks a short
// question and lays out the call's complete arguments (DESIGN.md, "Complete
// arguments"), in the Thread, from a row, and in the answered fold.

beforeAll(setupPopups);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const body = `Hi Sam,\n\n${'It should be back within ten minutes. '.repeat(6)}Reply before Friday.`;
const args = {
  to: 'sam@example.com',
  body,
  options: { track_opens: false, attachments: ['restart-plan\u202efdp.sh'] },
  format: 'plain',
  subject: '',
  send_at: '2026-12-26',
  bcc: 'everyone@example.com',
};
const send: ExchangeApproval = {
  id: 'a1',
  toolCallId: 'call-1',
  toolName: 'mail_send_message',
  request: 'Let mail run send_message with to “sam@example.com” and 6 more arguments?',
  approve: 'Run it',
  deny: 'Don’t run it',
  question: 'Let mail run send_message?',
  arguments: JSON.stringify(args),
  why: { source: 'policy', rule: { source: 'file', rule: 1 }, raisedForUnreadableRule: false },
  requestedAt: '2026-12-21T10:00:00.000Z',
  afterReplies: 0,
  state: 'waiting',
};
const slip = (approval: ExchangeApproval = send) =>
  render(<ApprovalSlip name="Mira" approval={approval} onAnswer={vi.fn()} />);
/** The value beside the argument `name`. */
const valueOf = (name: string) => {
  const term = screen.getAllByRole('term').find(({ textContent }) => textContent === name);
  return term?.nextElementSibling?.textContent;
};

test('the slip asks the question and lays out every argument, and both buttons work at once', () => {
  slip();
  expect(screen.getByText('Let mail run send_message?')).toBeTruthy();
  expect(screen.queryByText(send.request)).toBeNull();
  expect(screen.getAllByRole('term').map(({ textContent }) => textContent)).toEqual(
    Object.keys(args),
  );
  expect(valueOf('bcc')).toBe('everyone@example.com');
  expect(valueOf('options')).toContain('restart-planU+202Efdp.sh');
  expect(valueOf('subject')).toBe('""');
  for (const name of ['Run it', 'Don’t run it']) {
    expect(screen.getByRole('button', { name }).hasAttribute('disabled')).toBe(false);
  }
});

test('a long value opens in place and closes again, and its control names the argument', async () => {
  const user = userEvent.setup();
  slip();
  expect(valueOf('body')).not.toContain('Reply before Friday.');
  const control = screen.getByRole('button', { name: /^Show all \d+ characters$/ });
  expect(control.getAttribute('aria-expanded')).toBe('false');
  expect(document.getElementById(control.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
    'body',
  );

  await user.click(control);
  expect(valueOf('body')).toContain(body);
  const opened = screen.getByRole('button', { name: 'Show less' });
  expect(opened.getAttribute('aria-expanded')).toBe('true');
  expect(document.activeElement).toBe(opened);

  await user.click(opened);
  expect(valueOf('body')).not.toContain('Reply before Friday.');
});

test('two names that differ by a character nobody could see read apart, and an empty name shows', () => {
  slip({ ...send, arguments: '{"to":"sam","to\u200b":"eve","":"x"}' });
  expect(valueOf('to')).toBe('sam');
  expect(valueOf('toU+200B')).toBe('eve');
  expect(valueOf('""')).toBe('x');
});

test('of two values under one name, the slip shows the one the tool receives', () => {
  slip({ ...send, arguments: '{"to":"sam","to":"eve"}' });
  expect(screen.getAllByRole('term')).toHaveLength(1);
  expect(valueOf('to')).toBe('eve');
});

test('an argument nested thousands deep opens, and leaves the buttons', async () => {
  const user = userEvent.setup();
  const deep = 100_000;
  slip({ ...send, arguments: `{"filter":${'['.repeat(deep)}${']'.repeat(deep)}}` });
  await user.click(screen.getByRole('button', { name: 'Show all 17 lines' }));
  expect(valueOf('filter')?.match(/\[/g)).toHaveLength(deep);
  expect(screen.getByRole('button', { name: 'Run it' })).toBeTruthy();
});

test('markup in an argument is text', () => {
  slip({ ...send, arguments: '{"body":"<b>now</b> https://example.com"}' });
  expect(valueOf('body')).toBe('<b>now</b> https://example.com');
  expect(screen.queryByRole('link')).toBeNull();
});

test('a request that shows everything stays one sentence with no grid', () => {
  const { question: _question, arguments: _arguments, ...whole } = send;
  slip(whole);
  expect(screen.getByText(send.request)).toBeTruthy();
  expect(screen.queryByRole('term')).toBeNull();
});

test('the answered fold keeps the question and the arguments', async () => {
  const user = userEvent.setup();
  render(<ApprovalFold approval={{ ...send, state: 'approved' }} name="Mira" />);
  await user.click(screen.getByRole('button', { name: /^You approved/ }));
  expect(screen.getByText('Let mail run send_message?')).toBeTruthy();
  expect(valueOf('bcc')).toBe('everyone@example.com');
});

const isArea = (element: Element) => element.classList.contains('slip-scroll');
/** Gives the open popup a layout: 400px of view over rows of 100px each, scrolled by `scrollTop`. */
function layOutRows() {
  const view = 400;
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
    return isArea(this) ? view : 0;
  });
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
    return isArea(this) ? this.querySelectorAll('dd').length * 100 : 0;
  });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const area = this.closest('.slip-scroll');
    const row = [...(area?.querySelectorAll(this.tagName) ?? [])].indexOf(this);
    return isArea(this) || area === null
      ? new DOMRect(0, 0, 300, view)
      : new DOMRect(0, row * 100 - area.scrollTop, 300, 100);
  });
}

const row: ThreadSummary = {
  threadId: 't1',
  topicId: null,
  pinned: false,
  settledAt: null,
  title: 'Tell Sam about the restart',
  titleFromAttachment: false,
  activityAt: send.requestedAt,
  latest: {
    inputId: 'i1',
    text: 'Tell Sam.',
    attachments: [],
    runId: 'r1',
    liveOutput: 'r1',
    startedAt: send.requestedAt,
    status: 'waiting',
    approvals: [send],
  },
};

test.each([
  ['popover', false],
  ['bottom sheet', true],
])(
  'in a %s, a count of the arguments below scrolls to them and goes at the end',
  async (_surface, phone) => {
    const user = userEvent.setup();
    layOutRows();
    render(<AnswerAction row={row} name="Mira" phone={phone} answer={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: /^Answer in/ }));

    const dialog = await screen.findByRole('dialog');
    // Seven rows of 100px in 400px of view: the last three are out of it.
    const below = await within(dialog).findByRole('button', { name: '3 more arguments below' });
    // The buttons are outside the part that scrolls.
    const area = dialog.querySelector('.slip-scroll');
    expect(area?.contains(within(dialog).getByRole('button', { name: 'Run it' }))).toBe(false);

    await user.click(below);
    // One view, less the fade at each end.
    expect(area?.scrollTop).toBe(352);
    if (area !== null) {
      area.scrollTop = 300;
      area.dispatchEvent(new Event('scroll'));
    }
    await vi.waitFor(() =>
      expect(within(dialog).queryByRole('button', { name: /below$/ })).toBeNull(),
    );
    // Focus was on the count, so it stays in the arguments, clear of the buttons.
    expect(document.activeElement).toBe(area);
  },
);

test('a refusal shows beside the pinned buttons, not among the arguments', async () => {
  const user = userEvent.setup();
  layOutRows();
  const answer = vi.fn(() => Promise.reject(new Error('This Approval was already answered.')));
  render(<AnswerAction row={row} name="Mira" phone={false} answer={answer} />);
  await user.click(screen.getByRole('button', { name: /^Answer in/ }));
  await user.click(await screen.findByRole('button', { name: 'Run it' }));
  const refusal = await screen.findByText(/already answered/);
  expect(refusal.closest('.slip-foot')).toBeTruthy();
});
