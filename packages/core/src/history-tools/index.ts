import { Effect, Option, Schema } from 'effect';
import { approvalArgument, defineTool, ToolError } from '../tools.ts';
import { wordsOf } from '../thread-store/history-search.ts';
import type { ThreadStore } from '../thread-store/store.ts';
import {
  limitOf,
  maxEntries,
  maxEntryCharacters,
  maxPassageCharacters,
  maxPassages,
  maxQueryWords,
  maxThreads,
  maxTitleCharacters,
  shownText,
  skipOf,
} from './text.ts';

export {
  maxEntries,
  maxEntryCharacters,
  maxPassageCharacters,
  maxPassages,
  maxThreads,
  maxTitleCharacters,
  shownText,
} from './text.ts';
export type { ShownText } from './text.ts';

// Odin's own first tools: they read the history of the Agent's Threads, so
// the Agent can find and quote what was said in another Thread. All are of
// Tool class `read`. A tool is given the Agent whose Run calls it and reads
// that Agent's Threads only; a Thread of another Agent reads as not found.

/** What the history tools read from the Thread store. */
export type HistoryStore = Pick<
  typeof ThreadStore.Service,
  'searchHistory' | 'readThreadHistory' | 'listThreads'
>;

const asked = (description: string) => Schema.optionalKey(Schema.Number.annotate({ description }));
const limitFrom = (max: number) =>
  asked(`How many to return at most. Up to ${max}, which is also the default.`);
const skipFrom = asked(
  'How many to skip, to read the next page: the nextSkip of the last result, when it had one.',
);

const notFound = (threadId: string) =>
  new ToolError({ message: `No Thread has the id “${threadId}”. List Threads shows the ids.` });

/** A title as a result shows it, which is text like any other. */
const shownTitle = (title: string, titleBy: string) =>
  shownText({ text: title, by: titleBy, cap: maxTitleCharacters }).text;

function searchHistory(store: HistoryStore, agentName: string) {
  return defineTool({
    name: 'search_history',
    description:
      'Search what was said in all your Threads, the owner’s messages and your replies. ' +
      'Give a few plain words; passages that have more of them, and rarer ones, come first. ' +
      'Each passage says its Thread, when it was said and who wrote it. ' +
      'Use it to find something said in another Thread, then read that Thread for more.',
    toolClass: 'read',
    input: Schema.Struct({
      query: Schema.String.annotate({
        description: `The words to look for, at most ${maxQueryWords}.`,
      }),
      limit: limitFrom(maxPassages),
      skip: skipFrom,
    }),
    run: ({ query, limit, skip }) => {
      const count = wordsOf(query).length;
      if (count > maxQueryWords) {
        return Effect.fail(
          new ToolError({
            message: `This query has ${count} words, and search_history takes at most ${maxQueryWords}. Search for fewer words.`,
          }),
        );
      }
      const page = limitOf(limit, maxPassages);
      const from = skipOf(skip);
      return store.searchHistory({ agentName, query, limit: page, skip: from }).pipe(
        Effect.mapError((error) => new ToolError({ message: error.message })),
        Effect.map(({ passages, more }) => ({
          passages: passages.map((passage) => ({
            threadId: passage.threadId,
            threadTitle: shownTitle(passage.title, passage.titleBy),
            at: passage.at,
            ...shownText({ text: passage.text, by: passage.by, cap: maxPassageCharacters }),
          })),
          nextSkip: more ? from + page : undefined,
        })),
      );
    },
    approval: ({ query }) => ({
      request: `Search your Threads for “${approvalArgument(query)}”?`,
      approve: 'Search',
      deny: 'Don’t search',
    }),
  });
}

function readThread(store: HistoryStore, agentName: string) {
  return defineTool({
    name: 'read_thread',
    description:
      'Read one of your Threads from its start, a page at a time: the owner’s messages and your replies in order, ' +
      'with the tools each reply called and how they ended. A call with no end yet is waiting (for the owner’s ' +
      'answer), pending (not started) or running (started). It includes what is no longer in your context. ' +
      'It says whether the owner chose the Thread’s title (ownerTitled) and its Topic (ownerFiled).',
    toolClass: 'read',
    input: Schema.Struct({
      threadId: Schema.String.annotate({ description: 'The id of the Thread.' }),
      limit: limitFrom(maxEntries),
      skip: skipFrom,
    }),
    run: ({ threadId, limit, skip }) => {
      const page = limitOf(limit, maxEntries);
      const from = skipOf(skip);
      return store.readThreadHistory({ agentName, threadId, limit: page, skip: from }).pipe(
        Effect.mapError((error) => new ToolError({ message: error.message })),
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.fail(notFound(threadId)),
            onSome: (history) =>
              Effect.succeed({
                threadId: history.threadId,
                title: shownTitle(history.title, history.titleBy),
                ownerTitled: history.ownerTitled,
                ownerFiled: history.ownerFiled,
                total: history.total,
                entries: history.entries.map((entry) => ({
                  at: entry.at,
                  ...shownText({ text: entry.text, by: entry.by, cap: maxEntryCharacters }),
                  toolCalls: entry.toolCalls.length === 0 ? undefined : entry.toolCalls,
                })),
                nextSkip: from + page < history.total ? from + page : undefined,
              }),
          }),
        ),
      );
    },
    approval: ({ threadId }) => ({
      request: `Read the Thread “${approvalArgument(threadId)}”?`,
      approve: 'Read it',
      deny: 'Don’t read it',
    }),
  });
}

function listThreads(store: HistoryStore, agentName: string) {
  return defineTool({
    name: 'list_threads',
    description:
      'List your Threads, the latest activity first: each one’s id, title, Topic, whether the owner chose its ' +
      'title (ownerTitled) and its Topic (ownerFiled), whether it is pinned or settled, when it was last active ' +
      'and how its latest Run ended. A Thread the owner is done with is settled. Changing a title or a Topic the ' +
      'owner chose asks the owner first.',
    toolClass: 'read',
    input: Schema.Struct({
      topic: Schema.optionalKey(
        Schema.String.annotate({
          description: 'Only the Threads in this Topic, by name. “Unfiled” is the Threads in none.',
        }),
      ),
      settled: Schema.optionalKey(
        Schema.Boolean.annotate({
          description: 'true for settled Threads only, false for those not settled. Omit for both.',
        }),
      ),
      limit: limitFrom(maxThreads),
      skip: skipFrom,
    }),
    run: ({ topic, settled, limit, skip }) => {
      const page = limitOf(limit, maxThreads);
      const from = skipOf(skip);
      return store.listThreads({ agentName, topic, settled, limit: page, skip: from }).pipe(
        Effect.mapError((error) => new ToolError({ message: error.message })),
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(
                new ToolError({
                  message: `No Topic is named “${topic ?? ''}”. Use “Unfiled” for the Threads in no Topic.`,
                }),
              ),
            onSome: ({ rows, more }) =>
              Effect.succeed({
                threads: rows.map(({ titleBy, title, threadId, topic, ...thread }) => ({
                  threadId,
                  title: shownTitle(title, titleBy),
                  topic,
                  ...thread,
                })),
                nextSkip: more ? from + page : undefined,
              }),
          }),
        ),
      );
    },
    approval: () => ({
      request: 'List your Threads?',
      approve: 'List them',
      deny: 'Don’t list them',
    }),
  });
}

/** The history tools of the Agent `agentName`, which read the Threads of that Agent only. */
export function historyTools({
  store,
  agentName,
}: {
  readonly store: HistoryStore;
  readonly agentName: string;
}) {
  return [
    searchHistory(store, agentName),
    readThread(store, agentName),
    listThreads(store, agentName),
  ];
}
