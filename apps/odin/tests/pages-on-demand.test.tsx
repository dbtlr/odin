// @vitest-environment jsdom
// A page whose code loads on demand: what the region shows when that code
// fails to arrive, and how it tries again.
import { Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';
import { onDemand } from '../src/components/pages-on-demand.tsx';

// React's act environment never retries a render suspended on `use()` here,
// so these tests mount a plain root and wait for the DOM, as a browser would.
declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
let previous: boolean | undefined;
let roots: Array<Root> = [];

beforeEach(() => {
  previous = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
});

afterEach(() => {
  for (const root of roots) {
    root.unmount();
  }
  roots = [];
  globalThis.IS_REACT_ACT_ENVIRONMENT = previous;
});

function Greeting({ name }: { readonly name: string }) {
  return <p>Hello, {name}.</p>;
}

function show(Page: ReturnType<typeof onDemand<{ readonly name: string }>>) {
  const element = document.createElement('div');
  const root = createRoot(element);
  roots.push(root);
  root.render(
    <Suspense fallback={null}>
      <Page name="Mira" />
    </Suspense>,
  );
  return { element, root };
}

function pause(ms: number) {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function textOf(element: HTMLElement, expected: string) {
  await vi.waitFor(() => expect(element.textContent).toContain(expected), { timeout: 2000 });
}

test('a page whose code fails to load says so once, and opening it again tries again', async () => {
  const load = vi
    .fn<() => Promise<typeof Greeting>>()
    .mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module'))
    .mockResolvedValue(Greeting);
  const Page = onDemand(load);

  const first = show(Page);
  await textOf(first.element, 'This page could not load.');
  expect(first.element.querySelector('[role="alert"]')).not.toBeNull();
  // Showing the failure starts no new fetch.
  await pause(100);
  expect(load).toHaveBeenCalledTimes(1);

  first.root.unmount();
  roots = roots.filter((root) => root !== first.root);
  const second = show(Page);
  await textOf(second.element, 'Hello, Mira.');
  expect(load).toHaveBeenCalledTimes(2);
});

test('opening a page whose preload failed fetches it again', async () => {
  const load = vi
    .fn<() => Promise<typeof Greeting>>()
    .mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module'))
    .mockResolvedValue(Greeting);
  const Page = onDemand(load);

  await Page.preload();
  const { element } = show(Page);

  await textOf(element, 'Hello, Mira.');
  expect(load).toHaveBeenCalledTimes(2);
});

test('a page whose code has loaded renders without suspending', async () => {
  const load = vi.fn(async () => Greeting);
  const Page = onDemand(load);
  await Page.preload();

  const { element } = show(Page);
  await pause(0);

  expect(element.textContent).toBe('Hello, Mira.');
  expect(load).toHaveBeenCalledTimes(1);
});

test('a preload that succeeds while the failure shows is kept when the page renders again', async () => {
  const load = vi
    .fn<() => Promise<typeof Greeting>>()
    .mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module'))
    .mockResolvedValue(Greeting);
  const Page = onDemand(load);
  const { element, root } = show(Page);
  await textOf(element, 'This page could not load.');

  await Page.preload();
  for (const name of ['Mira', 'Nova']) {
    root.render(
      <Suspense fallback={null}>
        <Page name={name} />
      </Suspense>,
    );
    await textOf(element, `Hello, ${name}.`);
  }

  expect(load).toHaveBeenCalledTimes(2);
});

test('a page that waits for its code logs nothing when the code arrives', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  const Page = onDemand(async () => {
    await pause(10);
    return Greeting;
  });

  const { element } = show(Page);
  await textOf(element, 'Hello, Mira.');

  expect(logged).not.toHaveBeenCalled();
  logged.mockRestore();
});
