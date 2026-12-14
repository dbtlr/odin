import { randomUUID } from 'node:crypto';
import { Effect, Option, Schema } from 'effect';
import { approvalArgument, defineTool, ToolError } from '../tools.ts';
import type { ApprovalText } from '../tools.ts';
import type { CommandRejected } from '../thread-store/decider.ts';
import type { StoreError, ThreadStore } from '../thread-store/store.ts';

// Odin's own first tools that change something: they file the Agent's Threads
// under Topics and give a Thread a title. All are of Tool class
// `reversible-scoped`, and each acts on the Agent whose Run calls it, through
// the same commands the owner's own changes use (docs/thread-store.md,
// "Filing tools"). A command the store refuses reaches the model as a tool
// failure whose text is the refusal's sentence.

/** What the filing tools read from the Thread store and ask it to do. */
export type FilingStore = Pick<
  typeof ThreadStore.Service,
  'execute' | 'threadFiling' | 'runPrincipal'
>;

/** The name that stands for no Topic. Topic names cannot be it. */
const unfiled = 'Unfiled';

const refused = (error: CommandRejected | StoreError) => new ToolError({ message: error.message });

const threadUnavailable = () => new ToolError({ message: 'This Thread is unavailable.' });

function createTopic(store: FilingStore, agentName: string) {
  return defineTool({
    name: 'create_topic',
    description:
      'Create a Topic, a named place to file Threads. The name is one line of 1 to 80 characters ' +
      'and must differ from the name of every other Topic you have. Move a Thread into it with move_thread.',
    toolClass: 'reversible-scoped',
    input: Schema.Struct({ name: Schema.String.annotate({ description: 'The Topic’s name.' }) }),
    run: ({ name }) =>
      store.execute({ _tag: 'CreateTopic', agentId: agentName, topicId: randomUUID(), name }).pipe(
        Effect.mapError(refused),
        Effect.map(() => ({ topic: name.trim() })),
      ),
    approval: ({ name }) => ({
      request: `Create the Topic “${approvalArgument(name)}”?`,
      approve: 'Create it',
      deny: 'Don’t create it',
    }),
  });
}

/** The id of the Topic of the Agent's named `name`, null for Unfiled, or none for a name no Topic has. */
function destinationOf(
  name: string,
  topics: ReadonlyArray<{ id: string; name: string }>,
): Option.Option<{ id: string | null; name: string }> {
  const wanted = name.trim().toLowerCase();
  if (wanted === unfiled.toLowerCase()) {
    return Option.some({ id: null, name: unfiled });
  }
  return Option.fromNullishOr(topics.find((topic) => topic.name.toLowerCase() === wanted));
}

/** How much of another Thread's id a move Approval shows: enough to match against its address. */
const shownIdCharacters = 8;

function moveThread(store: FilingStore, agentName: string, ownThreadId: string) {
  const read = (threadId: string) => store.threadFiling({ agentName, threadId });
  return defineTool({
    name: 'move_thread',
    description:
      'Move one of your Threads to a Topic, or to Unfiled to take it out of its Topic. ' +
      'Name the Topic as list_threads shows it; create_topic makes a new one.',
    toolClass: 'reversible-scoped',
    input: Schema.Struct({
      threadId: Schema.String.annotate({ description: 'The id of the Thread.' }),
      topic: Schema.String.annotate({
        description: 'The name of the Topic to move it to, or “Unfiled”.',
      }),
    }),
    run: ({ threadId, topic }) =>
      Effect.gen(function* () {
        const filing = Option.getOrUndefined(yield* read(threadId));
        if (filing === undefined) {
          return yield* threadUnavailable();
        }
        const destination = destinationOf(topic, filing.topics);
        if (Option.isNone(destination)) {
          return yield* new ToolError({
            message: `No Topic is named “${topic.trim()}”. Create it with create_topic, or use “${unfiled}”.`,
          });
        }
        const { id, name } = destination.value;
        const events = yield* store.execute({
          _tag: 'MoveThread',
          agentId: agentName,
          threadId,
          from: filing.topicId,
          topicId: id,
        });
        return { threadId, topic: name, moved: events.length > 0 };
      }).pipe(Effect.mapError((error) => (error instanceof ToolError ? error : refused(error)))),
    // The Approval says which Thread moves so that no two Threads read alike:
    // the Run's own is "this Thread", and another is named by its title and
    // the start of its id, which the Thread's address shows, since two Threads
    // may share a title. A Thread the Agent cannot read is named by its id alone.
    approval: ({ threadId, topic }): Effect.Effect<ApprovalText> =>
      Effect.map(
        Effect.orElseSucceed(read(threadId), () => Option.none()),
        (filing) => {
          const name = Option.match(filing, {
            onNone: () => topic.trim(),
            onSome: (found) =>
              Option.match(destinationOf(topic, found.topics), {
                onNone: () => topic.trim(),
                onSome: (destination) => destination.name,
              }),
          });
          const thread =
            threadId === ownThreadId
              ? 'this Thread'
              : Option.match(filing, {
                  onNone: () => `the Thread “${approvalArgument(threadId)}”`,
                  onSome: ({ title }) =>
                    `“${approvalArgument(title)}” (Thread ${approvalArgument(threadId, shownIdCharacters)})`,
                });
          return {
            request: `Move ${thread} to ${approvalArgument(name)}?`,
            approve: 'Move it',
            deny: 'Leave it',
          };
        },
      ),
  });
}

function renameThread({
  store,
  agentName,
  threadId,
  runId,
}: {
  readonly store: FilingStore;
  readonly agentName: string;
  readonly threadId: string;
  readonly runId: string;
}) {
  return defineTool({
    name: 'rename_thread',
    description:
      'Give this Thread, the one you are working in, a title that says what it is about. ' +
      'It shows in place of the first message in the Thread list and at the top of the Thread. ' +
      'One line of 1 to 80 characters.',
    toolClass: 'reversible-scoped',
    input: Schema.Struct({ title: Schema.String.annotate({ description: 'The new title.' }) }),
    run: ({ title }) =>
      Effect.gen(function* () {
        const principal = yield* store.runPrincipal(runId);
        if (Option.isNone(principal)) {
          return yield* new ToolError({
            message: 'This Run has no Principal, so it cannot rename its Thread.',
          });
        }
        const events = yield* store.execute({
          _tag: 'RenameThread',
          agentId: agentName,
          threadId,
          principal: principal.value,
          title,
        });
        return { title: title.trim(), renamed: events.length > 0 };
      }).pipe(Effect.mapError((error) => (error instanceof ToolError ? error : refused(error)))),
    approval: ({ title }) => ({
      request: `Rename this Thread to “${approvalArgument(title)}”?`,
      approve: 'Rename it',
      deny: 'Keep the title',
    }),
  });
}

/**
 * The filing tools of the Agent `agentName` for its Run `runId` in the Thread
 * `threadId`. They change that Agent's Topics and Threads only, and
 * `rename_thread` renames the Run's own Thread.
 */
export function filingTools({
  store,
  agentName,
  threadId,
  runId,
}: {
  readonly store: FilingStore;
  readonly agentName: string;
  readonly threadId: string;
  readonly runId: string;
}) {
  return [
    createTopic(store, agentName),
    moveThread(store, agentName, threadId),
    renameThread({ store, agentName, threadId, runId }),
  ];
}
