import type { Page } from '@playwright/test';
import { expect, test } from './odin.ts';

// Each control is found by its accessible name. Playwright refuses a press that
// another element would receive, so a covered button or link that a test presses
// fails it. Filling a text field makes no such check.

type Press = (target: ReturnType<Page['getByRole']>) => Promise<void>;

async function send(page: Page, press: Press, text: string) {
  await page.getByRole('textbox', { name: /^Message Odin/ }).fill(text);
  await press(page.getByRole('button', { name: 'Send', exact: true }));
}

/** Leaves the open Thread for the Thread list, which a desktop shows beside it. */
async function showThreads(page: Page, press: Press, isMobile: boolean) {
  await press(
    isMobile
      ? page.getByRole('button', { name: /^Threads/ })
      : page.getByRole('button', { name: 'New Thread' }),
  );
}

async function renameThread(page: Page, press: Press, title: string) {
  await press(page.getByRole('button', { name: 'Thread menu' }));
  await press(page.getByRole('button', { name: 'Rename Thread' }));
  const field = page.getByRole('textbox', { name: 'Thread title' });
  await expect(field).toBeFocused();
  await field.fill(title);
  await press(page.getByRole('button', { name: 'Save title' }));
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
}

test('the owner sends a message and reads the reply', async ({ page, press, model }) => {
  model.reply({ text: 'The ferry leaves at nine.' });
  await page.goto('/chat');
  await send(page, press, 'When does the ferry leave?');

  await expect(page.getByText('The ferry leaves at nine.')).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('textbox', { name: /^Message Odin/ })).toBeInViewport({ ratio: 1 });
});

test('the owner settles a Thread, undoes it, and returns it with a new message', async ({
  page,
  press,
  model,
  isMobile,
}) => {
  model.reply({ text: 'The ferry leaves at nine.' }, { text: 'The last one is at six.' });
  await page.goto('/chat');
  await send(page, press, 'Ferry times');
  await expect(page.getByText('The ferry leaves at nine.')).toBeVisible();

  const threads = page.getByRole('navigation', { name: 'Threads' });
  const settle = async () => {
    await press(page.getByRole('button', { name: 'Thread menu' }));
    await press(page.getByRole('button', { name: 'Settle Thread' }));
    await expect(page.getByText('Ferry times settled.')).toBeVisible();
    await expect(threads.getByRole('link', { name: /Ferry times/ })).toBeHidden();
  };
  await settle();
  await press(page.getByRole('button', { name: 'Undo' }));
  await expect(threads.getByRole('link', { name: /Ferry times/ })).toBeVisible();

  // On a phone, settling went back to the list.
  if (isMobile) {
    await press(threads.getByRole('link', { name: /Ferry times/ }));
  }
  await settle();
  await press(page.getByRole('link', { name: /^Settled/ }));
  const settled = page.getByRole('navigation', { name: 'Settled' });
  await press(settled.getByRole('link', { name: /Ferry times/ }));
  await send(page, press, 'And the last one back?');
  await expect(page.getByText('The last one is at six.')).toBeVisible();

  await page.goto('/chat');
  await expect(threads.getByRole('link', { name: /Ferry times/ })).toBeVisible();
});

test('the owner renames a Thread from its menu', async ({ page, press, model, isMobile }) => {
  model.reply({ text: 'The ferry leaves at nine.' });
  await page.goto('/chat');
  await send(page, press, 'When does the ferry leave?');
  await expect(page.getByText('The ferry leaves at nine.')).toBeVisible();

  await renameThread(page, press, 'Ferry trip');
  // Saving goes back to the menu's first panel, so the menu is still open.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Rename Thread' })).toBeHidden();
  await showThreads(page, press, isMobile);
  await expect(
    page.getByRole('navigation', { name: 'Threads' }).getByRole('link', { name: /Ferry trip/ }),
  ).toBeVisible();
});

test('the owner answers an Approval from Needs you', async ({ page, press, model, isMobile }) => {
  // The Agent asks before it changes a title the owner gave.
  model.reply(
    { text: 'The ferry leaves at nine.' },
    {
      toolCalls: [{ id: 'call-1', name: 'rename_thread', arguments: '{"title":"Island weekend"}' }],
    },
    { text: 'Your Thread has its new title.' },
  );
  await page.goto('/chat');
  await send(page, press, 'When does the ferry leave?');
  await expect(page.getByText('The ferry leaves at nine.')).toBeVisible();
  await renameThread(page, press, 'Ferry trip');
  await page.keyboard.press('Escape');
  await send(page, press, 'Find a better title.');
  await expect(page.getByRole('button', { name: 'Keep the title' })).toBeVisible();

  await showThreads(page, press, isMobile);
  await press(page.getByRole('button', { name: 'Answer in Ferry trip' }));
  const slip = page.getByRole('dialog');
  // Odin isolates a title the Agent chose with invisible marks, so match around them.
  await expect(slip.getByText(/^Rename this Thread to .*Island weekend/)).toBeInViewport({
    ratio: 1,
  });
  await press(slip.getByRole('button', { name: 'Rename it' }));
  await expect(slip).toBeHidden();

  // A Thread settles itself once a Run with an answered Approval completes.
  await expect(page.getByText('Island weekend settled.')).toBeVisible();
  await press(page.getByRole('link', { name: /^Settled/ }));
  await press(
    page.getByRole('navigation', { name: 'Settled' }).getByRole('link', { name: /Island weekend/ }),
  );
  await expect(page.getByText('Your Thread has its new title.')).toBeVisible();
});

test('in a very short window, the owner reads every argument and answers', async ({
  page,
  press,
  model,
  isMobile,
}) => {
  const title = 'Ferry timetable for the outer islands on public holidays in winter';
  const lines = Array.from({ length: 6 }, (_, at) => [`note_${at}`, 'The ferry leaves at nine.']);
  model.reply(
    { text: 'The ferry leaves at nine.' },
    {
      toolCalls: [
        {
          id: 'call-1',
          name: 'rename_thread',
          arguments: JSON.stringify({ title, ...Object.fromEntries(lines) }),
        },
      ],
    },
    { text: 'Your Thread has its new title.' },
  );
  await page.goto('/chat');
  await send(page, press, 'When does the ferry leave?');
  await expect(page.getByText('The ferry leaves at nine.')).toBeVisible();
  await renameThread(page, press, 'Ferry trip');
  await page.keyboard.press('Escape');
  await send(page, press, 'Find a better title.');
  await expect(page.getByRole('button', { name: 'Keep the title' })).toBeVisible();

  // A 1280 by 1024 window at 400% zoom.
  await page.setViewportSize({ width: 320, height: 256 });
  await showThreads(page, press, true);
  const open = page.getByRole('button', { name: 'Answer in Ferry trip' });
  await press(open);
  const slip = page.getByRole('dialog');

  if (!isMobile) {
    // At its top, a mouse's drag down on the slip puts the sheet away. Hovering
    // waits until the sheet has stopped sliding in.
    await slip.getByText('Needs your approval').hover();
    await page.mouse.down();
    await page.mouse.move(160, 250, { steps: 10 });
    await page.mouse.up();
    await expect(slip).toBeHidden();
    await press(open);
  }

  const more = slip.getByRole('button', { name: /below$/ });
  const last = slip.getByRole('term').last();
  await expect(more).toBeInViewport({ ratio: 1 });
  await expect(last).not.toBeInViewport();
  // One line at a time brings the last argument into view well within this.
  for (let presses = 0; presses < 40 && (await more.isVisible()); presses += 1) {
    await press(more);
  }
  await expect(more).toBeHidden();
  await expect(last).toBeInViewport({ ratio: 1 });

  for (const name of ['Rename it', 'Keep the title']) {
    const button = slip.getByRole('button', { name });
    await button.scrollIntoViewIfNeeded();
    await expect(button).toBeInViewport({ ratio: 1 });
  }
  if (!isMobile) {
    // With all of it scrolled, a drag from the grabber still puts the sheet away.
    const sheet = await slip.boundingBox();
    if (sheet === null) {
      throw new Error('The sheet is not shown');
    }
    await page.mouse.move(160, sheet.y + 15);
    await page.mouse.down();
    await page.mouse.move(160, 250, { steps: 10 });
    await page.mouse.up();
    await expect(slip).toBeHidden();
    await press(open);
  }
  // An answer that fails says so where the owner is looking.
  await page.route('**/api/chat/approval', (route) => route.abort());
  await press(slip.getByRole('button', { name: 'Rename it' }));
  // Whole, but for the part of a pixel a phone's scale can cut.
  await expect(slip.getByRole('alert')).toBeInViewport({ ratio: 0.95 });
  await page.unroute('**/api/chat/approval');
  await press(slip.getByRole('button', { name: 'Rename it' }));
  await expect(slip).toBeHidden();
});

test('a press on a Needs you label, just above its action, opens the Thread', async ({
  page,
  press,
  model,
  isMobile,
}) => {
  // The one scripted reply fails. Send again would make a Model call with no
  // reply left, which fails the test.
  model.reply({ status: 400 });
  await page.goto('/chat');
  const text = 'When does the ferry to the outer islands leave on a public holiday in winter?';
  await send(page, press, text);
  const failure = page.getByRole('button', { name: /^Reply failed/ });
  await expect(failure).toBeVisible();
  await showThreads(page, press, isMobile);
  await expect(failure).toBeHidden();

  const threads = page.getByRole('navigation', { name: 'Threads' });
  const label = await threads.getByText(text).boundingBox();
  const action = await threads.getByRole('button', { name: /^Send again in/ }).boundingBox();
  if (label === null || action === null) {
    throw new Error('The Needs you row is not laid out');
  }
  expect(action.width).toBeGreaterThanOrEqual(44);
  expect(action.height).toBeGreaterThanOrEqual(44);
  const x = action.x + 4;
  // The last row of pixels that the label reaches. The action's hit area starts in it.
  const y = Math.ceil(label.y + label.height) - 1;
  expect(x, 'the label runs over the action').toBeLessThan(label.x + label.width);
  await (isMobile ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
  await expect(failure).toBeVisible();
});
