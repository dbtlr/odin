import { sendRequestName } from '@odin/core/requests/names';
import { clock } from '../../chat/status.tsx';

// The Callers section's words (apps/odin/DESIGN.md, "Callers"): each tool Odin
// can serve by what it reads, and when something happened to a Caller.

interface ToolWords {
  readonly label: string;
  readonly hint?: string;
}

/** The tools in the groups and the order the page shows. */
const groups: ReadonlyArray<{
  readonly title: string;
  readonly tools: Readonly<Record<string, ToolWords>>;
}> = [
  {
    title: 'Threads',
    tools: {
      search_history: { label: 'Search Threads' },
      list_threads: { label: 'List Threads' },
      read_thread: { label: 'Read a Thread' },
    },
  },
  {
    title: 'Memory and briefs',
    tools: {
      read_brief: { label: 'Read the briefs' },
      search_memory: { label: 'Search memory' },
      read_memory: { label: 'Read a memory note' },
      read_memory_profile: { label: 'Read the memory profile' },
      hindsight_recall: { label: 'Recall from memory' },
      hindsight_reflect: { label: 'Ask memory a question' },
    },
  },
  {
    title: 'Schedules',
    tools: {
      list_schedules: { label: 'List Schedules' },
      schedule_history: {
        label: 'Read Schedule runs',
        hint: 'Includes what Connections were sent and what they answered.',
      },
    },
  },
];

export interface ToolRow {
  readonly name: string;
  readonly label?: string;
  readonly hint?: string;
}

export interface ToolGroup {
  readonly title: string;
  readonly tools: ReadonlyArray<ToolRow>;
}

/** `names` in the page's groups. A name with no words of its own ends the list, by its name alone. */
export function toolGroups(names: ReadonlyArray<string>): ReadonlyArray<ToolGroup> {
  const known = groups.map(({ title, tools }): ToolGroup => ({
    title,
    tools: Object.entries(tools).flatMap(([name, words]): ReadonlyArray<ToolRow> =>
      names.includes(name) ? [{ name, ...words }] : [],
    ),
  }));
  const placed = new Set(known.flatMap(({ tools }) => tools.map(({ name }) => name)));
  const others = names.flatMap((name): ReadonlyArray<ToolRow> =>
    placed.has(name) ? [] : [{ name }],
  );
  return [...known, { title: 'Other tools', tools: others }].filter(
    ({ tools }) => tools.length > 0,
  );
}

const startOfDay = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());

/** The day of `iso` inside a sentence: "today", "yesterday" or "12 Dec", with the year when it is another. */
export function dayWords(iso: string, now = new Date()): string {
  const date = new Date(iso);
  const days = (startOfDay(now) - startOfDay(date)) / 86_400_000;
  if (days === 0) {
    return 'today';
  }
  if (days === 1) {
    return 'yesterday';
  }
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    ...(date.getFullYear() !== now.getFullYear() && { year: 'numeric' }),
  });
}

/** The day and time of `iso` inside a sentence: "today at 15:52". */
export const momentWords = (iso: string): string => `${dayWords(iso)} at ${clock(iso)}`;

/** What a Caller may do, for its row: "Requests and 3 tools", "Requests" or "3 tools". */
export function grantWords(granted: ReadonlyArray<string>): string {
  const requests = granted.includes(sendRequestName);
  const count = granted.length - Number(requests);
  const tools = count === 1 ? '1 tool' : `${count} tools`;
  return requests ? (count === 0 ? 'Requests' : `Requests and ${tools}`) : tools;
}
