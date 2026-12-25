import type { Page } from '@playwright/test';
import { expect, test } from './odin.ts';

const password = 'correct horse battery';
test.use({ password });

const field = (page: Page) => page.getByLabel('Password', { exact: true });
const logIn = (page: Page) => page.getByRole('button', { name: 'Log in' });
const composer = (page: Page) => page.getByRole('textbox', { name: /^Message Odin/ });

test('the login leads on to the address that was asked for', async ({ page, press }) => {
  await page.goto('/chat?settings=callers');
  await expect(page).toHaveURL(/\/login\?next=/);
  await expect(field(page)).toBeFocused();
  const mark = page.locator('.login img');
  const places = async () => [
    await mark.boundingBox(),
    await page.getByRole('heading', { name: 'Log in to Odin' }).boundingBox(),
    await field(page).boundingBox(),
  ];
  const atRest = await places();
  const button = await logIn(page).boundingBox();
  expect(button).toMatchObject({ width: 300, height: 44 });

  await field(page).fill('incorrect');
  await press(page.getByRole('button', { name: 'Show password' }));
  await expect(field(page)).toHaveAttribute('type', 'text');
  await press(logIn(page));
  await expect(page.getByRole('alert')).toHaveText('Wrong password. Try again.');
  await expect(field(page)).toBeFocused();
  expect(await places()).toEqual(atRest);
  expect((await logIn(page).boundingBox())?.y).toBeGreaterThan(button?.y ?? Infinity);

  // The refused password is selected, so typing replaces it.
  await page.keyboard.type(password);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/chat\?settings=callers$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Callers' })).toBeVisible();
});

test('a login that ends covers the open page and keeps its draft', async ({
  page,
  press,
  context,
}) => {
  await page.goto('/login');
  await field(page).fill(password);
  await press(logIn(page));
  await press(composer(page));
  await composer(page).fill('Half a thought');

  await context.clearCookies();
  const cover = page.getByRole('dialog', { name: 'Log in to Odin' });
  await expect(cover).toBeVisible();
  await expect(field(page)).toBeFocused();
  expect(await cover.boundingBox()).toEqual({ x: 0, y: 0, ...page.viewportSize() });
  // Nothing behind it can take the focus.
  await composer(page).focus();
  await expect(field(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(cover).toBeVisible();

  await field(page).fill(password);
  await press(logIn(page));
  await expect(cover).toBeHidden();
  await expect(composer(page)).toHaveValue('Half a thought');
  await expect(composer(page)).toBeFocused();
});

test('a title being typed outlasts a login that ends, and the first press logs in', async ({
  page,
  press,
  model,
  context,
}) => {
  await page.goto('/login');
  await field(page).fill(password);
  await press(logIn(page));
  model.reply({ text: 'The ferry leaves at nine.' });
  await composer(page).fill('Ferry times');
  await press(page.getByRole('button', { name: 'Send', exact: true }));
  await expect(page.getByText('The ferry leaves at nine.')).toBeVisible();
  await press(page.getByRole('button', { name: 'Thread menu' }));
  await press(page.getByRole('button', { name: 'Rename Thread' }));
  const title = page.getByRole('textbox', { name: 'Thread title' });
  await title.fill('Half a title');

  await context.clearCookies();
  const cover = page.getByRole('dialog', { name: 'Log in to Odin' });
  await expect(cover).toBeVisible();
  await expect(field(page)).toBeFocused();
  await page.keyboard.type(password);
  await press(logIn(page));
  await expect(cover).toBeHidden();
  await expect(title).toHaveValue('Half a title');
  await press(page.getByRole('button', { name: 'Save title' }));
  await expect(page.getByRole('heading', { level: 1, name: 'Half a title' })).toBeVisible();
});

test('a login that ends again at once can be tried again', async ({ page, press, context }) => {
  await page.goto('/login');
  await field(page).fill(password);
  await press(logIn(page));
  await composer(page).fill('Half a thought');
  await context.clearCookies();
  const cover = page.getByRole('dialog', { name: 'Log in to Odin' });
  await expect(cover).toBeVisible();

  // Accepted, but the browser gets no cookie, so the next read is refused. The
  // page stays covered until that read says so.
  await page.route('**/api/login', (route) => route.fulfill({ status: 204 }));
  const gate = new EventTarget();
  const opened = new Promise((resolve) => {
    gate.addEventListener('open', resolve);
  });
  await page.route('**/api/threads*', async (route) => {
    await opened;
    await route.continue();
  });
  await field(page).fill(password);
  await press(logIn(page));
  const busy = page.getByRole('button', { name: 'Logging in…' });
  await expect(busy).toBeVisible();
  // Coming back to the window reads again, and that settles nothing yet either.
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForTimeout(500);
  await expect(busy).toBeVisible();
  await page.unroute('**/api/login');
  gate.dispatchEvent(new Event('open'));

  await expect(logIn(page)).toBeEnabled();
  await expect(field(page)).toHaveValue('');
  await field(page).fill(password);
  await press(logIn(page));
  await expect(cover).toBeHidden();
  await expect(composer(page)).toHaveValue('Half a thought');
});

test('no other site can embed an answer, an open file or a refusal included', async ({ page }) => {
  const refused = await page.request.get('/health', {
    headers: { origin: 'https://evil.example' },
  });
  expect(refused.status()).toBe(403);
  expect(refused.headers()['cross-origin-resource-policy']).toBe('same-origin');
  for (const path of ['/manifest.json', '/icons/odin-192.png', '/login']) {
    const response = await page.request.get(path);
    expect(response.headers()['cross-origin-resource-policy'], path).toBe('same-origin');
  }
});

test('going back while the login has ended keeps the page behind the cover', async ({
  page,
  press,
  context,
}) => {
  await page.goto('/login');
  await field(page).fill(password);
  await press(logIn(page));
  await composer(page).fill('Half a thought');
  await press(page.getByRole('button', { name: 'Settings' }));
  await expect(page).toHaveURL(/settings=/);

  await context.clearCookies();
  const cover = page.getByRole('dialog', { name: 'Log in to Odin' });
  await expect(cover).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/chat$/);
  await expect(cover).toBeVisible();

  await field(page).fill(password);
  await press(logIn(page));
  await expect(cover).toBeHidden();
  await expect(composer(page)).toHaveValue('Half a thought');
});

test('Log out ends the login in this browser', async ({ page, press }) => {
  await page.goto('/login?next=/chat?settings=index');
  await field(page).fill(password);
  await press(logIn(page));
  const settings = page.getByRole('navigation', { name: 'Settings' });
  // The page names the theme once it takes presses.
  await expect(settings.getByRole('link', { name: 'Theme Fjord' })).toBeVisible();
  const row = settings.getByRole('button');
  await expect(row).toHaveText('Log out');
  await press(row);

  await expect(page).toHaveURL(/\/login$/);
  await page.goto('/chat');
  await expect(page).toHaveURL(/\/login\?next=/);
});

test('a short window scrolls to Log in', async ({ page, press }) => {
  await page.setViewportSize({ width: 320, height: 260 });
  await page.goto('/login');
  await press(logIn(page));
  await expect(page.getByRole('alert')).toHaveText('Enter your password.');
  await logIn(page).scrollIntoViewIfNeeded();
  await expect(logIn(page)).toBeInViewport({ ratio: 1 });
  // Nothing is cut off at the top either.
  await page.locator('.login img').scrollIntoViewIfNeeded();
  await expect(page.locator('.login img')).toBeInViewport({ ratio: 1 });
});

test('a password sent before the page is ready logs in, and never reaches the address', async ({
  page,
  press,
}) => {
  const addresses: Array<string> = [];
  page.on('request', (request) => addresses.push(request.url()));
  const gate = new EventTarget();
  const opened = new Promise((resolve) => {
    gate.addEventListener('open', resolve);
  });
  await page.route('**/assets/*.js', async (route) => {
    await opened;
    await route.continue();
  });
  await page.goto('/login', { waitUntil: 'commit' });
  await field(page).fill(password);
  await press(logIn(page));
  gate.dispatchEvent(new Event('open'));

  await expect(page).toHaveURL(/\/chat$/);
  expect(addresses.join('\n')).not.toMatch(/correct|horse/);
});
