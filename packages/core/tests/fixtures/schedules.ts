// The Schedules the Schedule tests share. No test runner imports here.
import type { ScheduleDefinition } from '../../src/schedules/model.ts';

/** A disk check every 90 minutes that posts every result, with nothing granted. */
export const diskCheck = {
  name: 'Disk check',
  instructions: 'Check the disks.',
  rule: { kind: 'interval', minutes: 90, from: '2027-01-04T06:00:00.000Z' },
  work: {
    kind: 'action',
    action: { tool: 'fleet_disk_usage', arguments: { host: 'valhalla' } },
    report: 'direct',
  },
  reporting: 'every-result',
  maxActive: 1,
  missed: 'latest',
  access: { tools: [], history: false, memory: false, ownExecutions: false },
} as const satisfies Omit<ScheduleDefinition, 'destination'>;
