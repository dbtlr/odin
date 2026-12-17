// @vitest-environment jsdom
// A Schedule's report in the Thread and in the list (DESIGN.md, "Reports").
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { afterEach, expect, test } from 'vite-plus/test';
import { ReportEntry } from '../src/components/chat/report.tsx';
import { ThreadList } from '../src/components/chat/list.tsx';
import { Status } from '../src/components/chat/status.tsx';

afterEach(cleanup);
const identity = { name: 'Mira', initial: 'M', avatarUrl: undefined };
const report = {
  scheduleId: 'disk-check',
  scheduleName: 'Disk check',
  executionId: 'x1',
  author: 'scheduler' as const,
  deliveredAt: '2027-01-04T10:04:00',
  ranAt: '2027-01-04T10:00:00',
  rule: { kind: 'interval' as const, minutes: 60, from: '2027-01-04T06:00:00.000Z' },
  text: 'The cache volume is 84% full.\nThe alert threshold is 80%.',
  afterInput: null,
};

test('a direct report is the tool’s plain text under the Schedule’s fold, with no byline', async () => {
  const { container } = render(<ReportEntry report={report} identity={identity} />);
  const fold = screen.getByRole('button', { name: /Disk check ran at 10:00/ });
  expect(container.querySelector('.byline')).toBeNull();
  const text = container.querySelector('.direct-report');
  expect(text?.textContent).toBe('The cache volume is 84% full.\nThe alert threshold is 80%.');
  expect(text?.querySelector('strong')).toBeNull();
  await userEvent.setup().click(fold);
  expect(screen.getByText('Disk check, a Schedule for every hour')).toBeTruthy();
  expect(screen.getByText('Reported at 10:04')).toBeTruthy();
});

test('an Agent’s report keeps its byline and prose', () => {
  const { container } = render(
    <ReportEntry
      report={{ ...report, author: 'agent', text: 'Two articles are **new** since the last run.' }}
      identity={identity}
    />,
  );
  expect(container.querySelector('.byline')?.textContent).toMatch(/Mira$/);
  expect(container.querySelector('.prose strong')?.textContent).toBe('new');
});

test('the header says when the last report arrived', () => {
  render(<Status reportedAt="2027-01-04T10:04:00" />);
  expect(screen.getByText('Last report at 10:04')).toBeTruthy();
});

test('a Thread that holds only reports is listed as reported, from a Schedule', async () => {
  const rootRoute = createRootRoute({
    component: () => (
      <ThreadList
        topics={[]}
        rows={[
          {
            threadId: 'disk-thread',
            topicId: null,
            pinned: false,
            settledAt: null,
            title: 'Server health',
            titleFromAttachment: false,
            activityAt: new Date().toISOString(),
            report: {
              scheduleId: 'disk-check',
              scheduleName: 'Disk check',
              executionId: 'x1',
              author: 'scheduler',
              deliveredAt: new Date().toISOString(),
            },
          },
        ]}
        retry={() => undefined}
        busy={new Set()}
        errors={new Map()}
      />
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  render(<RouterProvider router={router} />);
  const row = await screen.findByRole('link', { name: /Server health/ });
  expect(within(row).getByText('Reported')).toBeTruthy();
  expect(within(row).getByRole('img', { name: 'from a Schedule' })).toBeTruthy();
  expect(screen.queryByText('Needs you')).toBeNull();
});
