// @vitest-environment jsdom
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import { afterEach, expect, test } from 'vite-plus/test';
import { OwnerMessage } from '../src/components/chat/attachments.tsx';

afterEach(cleanup);
const id = (digit: string) => digit.repeat(64);
function stored(name: string, contentType: string, digit: string, size = 38_912) {
  return { id: id(digit), name, contentType, size, url: `/api/attachments/${id(digit)}` };
}
const shot = (n: string) => stored(`shot-${n}.png`, 'image/png', n);
const log = stored('cliproxy.log', 'text/plain; charset=utf-8', 'f');

test('one image opens full size in a new tab, with no pill without text', () => {
  const { container } = render(<OwnerMessage entry={{ text: '', attachments: [shot('1')] }} />);
  const link = screen.getByRole('link', { name: 'shot-1.png' });
  expect(link.getAttribute('href')).toBe(`/api/attachments/${id('1')}`);
  expect(link.getAttribute('target')).toBe('_blank');
  expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  expect(container.querySelector('.attached-images')?.getAttribute('data-count')).toBe('1');
  expect(container.querySelector('.owner')).toBeNull();
});

test('three images form a grid ahead of the files and the pill', () => {
  const { container } = render(
    <OwnerMessage
      entry={{
        text: 'This is what the gateway shows',
        attachments: [shot('1'), log, shot('2'), shot('3')],
      }}
    />,
  );
  const grid = container.querySelector<HTMLElement>('.attached-images')!;
  expect(grid.getAttribute('data-count')).toBe('3');
  expect(
    within(grid)
      .getAllByRole('img')
      .map((img) => img.getAttribute('alt')),
  ).toEqual(['shot-1.png', 'shot-2.png', 'shot-3.png']);
  const parts = [...container.querySelector('.owner-message')!.children].map(
    (part) => part.className,
  );
  expect(parts).toEqual(['attached-images', 'file-row', 'owner']);
  expect(screen.getByText('This is what the gateway shows')).toBeTruthy();
});

test('a text file is a file row whose Open reads it in a new tab', () => {
  render(<OwnerMessage entry={{ text: 'Logs', attachments: [log] }} />);
  const row = screen.getByText('cliproxy.log').closest<HTMLElement>('.file-row')!;
  expect(row.textContent).toContain('Text, 38 KB');
  const open = within(row).getByRole('link', { name: 'Open cliproxy.log' });
  expect(open.textContent).toBe('Open');
  expect(open.getAttribute('href')).toBe(log.url);
  expect(open.getAttribute('target')).toBe('_blank');
  expect(open.getAttribute('rel')).toBe('noopener noreferrer');
});

test('an image that cannot be shown takes a file row instead', () => {
  const { container } = render(<OwnerMessage entry={{ text: '', attachments: [shot('1')] }} />);
  fireEvent.error(screen.getByRole('img', { name: 'shot-1.png' }));
  expect(screen.queryByRole('img')).toBeNull();
  const row = container.querySelector<HTMLElement>('.file-row')!;
  expect(row.textContent).toContain('shot-1.png');
  expect(row.textContent).toContain('Image, 38 KB');
  expect(within(row).getByRole('link', { name: 'Open shot-1.png' })).toBeTruthy();
});
