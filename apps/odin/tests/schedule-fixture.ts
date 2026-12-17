// The Schedules the Schedule page tests share, and a stand-in server for them. No test runner imports here.
import { vi } from 'vite-plus/test';
import type { ScheduleView, SchedulesView } from '../src/schedule-api.ts';

export const soon = new Date(Date.now() + 3_600_000).toISOString();

export function schedule(over: Partial<ScheduleView> & { readonly id: string }): ScheduleView {
  return {
    status: 'active',
    approval: { tool: 'lab_disk_usage', arguments: { volume: 'cache' }, version: '3' },
    revision: 'rev-1',
    nextFiring: soon,
    waiting: 0,
    destinationTitle: 'Server health',
    definition: {
      name: 'Disk check',
      instructions: '',
      rule: { kind: 'interval', minutes: 60, from: '2027-01-04T06:00:00.000Z' },
      work: {
        kind: 'action',
        action: { tool: 'lab_disk_usage', arguments: { volume: 'cache' } },
        report: 'direct',
      },
      reporting: 'findings-and-failures',
      maxActive: 1,
      missed: 'latest',
      destination: 'server-health',
      access: { tools: [], history: false, memory: false, ownExecutions: false },
    },
    ...over,
  };
}

export const catalog = [
  { name: 'lab_disk_usage', title: 'Check disk usage', version: '3', connection: 'lab' },
  { name: 'lab_list_saved', title: 'List saved articles', connection: 'lab' },
];

export function view(over: Partial<SchedulesView> = {}): SchedulesView {
  return {
    schedules: [schedule({ id: 'disk' })],
    catalog,
    threads: [{ threadId: 'server-health', title: 'Server health' }],
    executions: [],
    moreRuns: false,
    skipped: [],
    execution: null,
    ...over,
  };
}

/** Stubs the server: the Thread list with `waiting` executions, Schedules as `schedules` gives them. */
export function serve(
  schedules: (url: URL) => SchedulesView,
  { waiting = 0, change }: { waiting?: number; change?: (body: unknown) => Response } = {},
) {
  const posted: Array<unknown> = [];
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(input, 'http://odin.test');
    if (url.pathname === '/api/schedules' && init?.method === 'POST') {
      const body: unknown = JSON.parse(String(init.body));
      posted.push(body);
      return change?.(body) ?? Response.json({ deleted: 'disk' });
    }
    if (url.pathname === '/api/schedules') {
      return Response.json(schedules(url));
    }
    if (url.pathname === '/api/threads') {
      return Response.json({ topics: [], threads: [], transcript: [], schedulesWaiting: waiting });
    }
    return Response.json({ error: 'Not part of this test.' }, { status: 404 });
  });
  return posted;
}
