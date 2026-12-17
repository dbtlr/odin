import { randomUUID } from 'node:crypto';
import { Effect, Option, Schema } from 'effect';
import { approvalArgument, defineTool, ToolError } from '../tools.ts';
import type { ApprovalText } from '../tools.ts';
import { isSingleLineName } from '../thread-store/decider.ts';
import type { CommandRejected } from '../thread-store/decider.ts';
import type { OwnerChoiceCheck } from '../thread-store/events.ts';
import type { StoreError, ThreadFiling, ThreadStore } from '../thread-store/store.ts';

// Odin's own first tools that change something: they file the Agent's Threads
// under Topics and give a Thread a title. All are of Tool class
// `reversible-scoped`, and each acts on the Agent whose Run calls it, through
// the same commands the owner's own changes use (docs/thread-store.md,
// "Filing tools"). A command the store refuses reaches the model as a tool
// failure whose text is the refusal's sentence. `move_thread` and
// `rename_thread` check the owner's choices: a change to a title or a Topic the
// owner chose asks the owner first, and the call runs against the value its
// decision recorded, so an approved call never overwrites a newer choice. A
// call the owner did not approve never changes a choice that is the owner's
// when it runs.

/** What the filing tools read from the Thread store and ask it to do. */
export type FilingStore = Pick<
  typeof ThreadStore.Service,
  'execute' | 'threadFiling' | 'runPrincipal'
>;

/** The name that stands for no Topic. Topic names cannot be it. */
const unfiled = 'Unfiled';

const refused = (error: CommandRejected | StoreError) => new ToolError({ message: error.message });

const threadUnavailable = () => new ToolError({ message: 'This Thread is unavailable.' });

/** What the model is told when the value a call's decision recorded changed before it ran. */
export const changedWhileWaiting = {
  title: 'This Thread’s title changed while the call waited, so Odin did not rename it.',
  topic: 'The Thread’s Topic changed while the call waited, so Odin did not move it.',
} as const;

/**
 * The tool failure for a command the store refused. A stale title or filing,
 * when the call runs against a recorded value, is that value changing while
 * the call waited.
 */
const refusedAgainst =
  (recorded: OwnerChoiceCheck | null) => (error: ToolError | CommandRejected | StoreError) => {
    if (error instanceof ToolError) {
      return error;
    }
    if (recorded !== null && error._tag === 'CommandRejected') {
      if (recorded.choice === 'title' && error.rule === 'StaleTitle') {
        return new ToolError({ message: changedWhileWaiting.title });
      }
      if (recorded.choice === 'topic' && error.rule === 'StaleFiling') {
        return new ToolError({ message: changedWhileWaiting.topic });
      }
    }
    return refused(error);
  };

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

/** What the check of `move_thread` reads of the Thread `filing` for a move to `topic`. */
function topicCheck(filing: ThreadFiling, topic: string): OwnerChoiceCheck {
  const { topicId, topicByOwner, topics } = filing;
  return {
    choice: 'topic',
    value: topicId,
    byOwner: topicByOwner,
    raised:
      topicByOwner &&
      Option.match(destinationOf(topic, topics), {
        onNone: () => false,
        onSome: (destination) => destination.id !== topicId,
      }),
  };
}

/** How much of another Thread's id a move Approval shows: enough to match against its address. */
const shownIdCharacters = 8;

/** The sentence an Approval adds about the Topic the owner chose for a Thread, when it is the owner's. */
function ownersTopic(recorded: OwnerChoiceCheck | null, filing: Option.Option<ThreadFiling>) {
  if (recorded?.choice !== 'topic' || !recorded.byOwner) {
    return '';
  }
  if (recorded.value === null) {
    return ` You left it ${unfiled}.`;
  }
  const { value } = recorded;
  const topic = Option.getOrUndefined(filing)?.topics.find(({ id }) => id === value);
  return topic === undefined ? '' : ` You filed it under ${approvalArgument(topic.name)}.`;
}

function moveThread(store: FilingStore, agentName: string, ownThreadId: string) {
  const read = (threadId: string) => store.threadFiling({ agentName, threadId });
  return defineTool({
    name: 'move_thread',
    description:
      'Move one of your Threads to a Topic, or to Unfiled to take it out of its Topic. ' +
      'Name the Topic as list_threads shows it; create_topic makes a new one. ' +
      'Moving a Thread whose Topic the owner chose asks the owner first; list_threads shows which (ownerFiled).',
    toolClass: 'reversible-scoped',
    input: Schema.Struct({
      threadId: Schema.String.annotate({ description: 'The id of the Thread.' }),
      topic: Schema.String.annotate({
        description: 'The name of the Topic to move it to, or “Unfiled”.',
      }),
    }),
    // The check reads the named Thread's Topic, and raises a move of a Thread
    // the owner filed to any other Topic the Agent has.
    check: ({ threadId, topic }) =>
      Effect.map(read(threadId), (found) =>
        Option.getOrNull(Option.map(found, (filing) => topicCheck(filing, topic))),
      ),
    // A Topic other than the one the decision recorded, or a move the owner
    // did not approve that the check would raise now, fails before the
    // destination is looked up.
    run: ({ threadId, topic }, recorded, approved) =>
      Effect.gen(function* () {
        const filing = Option.getOrUndefined(yield* read(threadId));
        if (filing === undefined) {
          return yield* threadUnavailable();
        }
        if (
          (recorded?.choice === 'topic' && recorded.value !== filing.topicId) ||
          (!approved && topicCheck(filing, topic).raised)
        ) {
          return yield* new ToolError({ message: changedWhileWaiting.topic });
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
          from: recorded?.choice === 'topic' ? recorded.value : filing.topicId,
          topicId: id,
          source: 'agent',
        });
        return { threadId, title: filing.title, topic: name, moved: events.length > 0 };
      }).pipe(Effect.mapError(refusedAgainst(recorded))),
    // The Approval says which Thread moves so that no two Threads read alike:
    // the Run's own is "this Thread", and another is named by its title and
    // the start of its id, which the Thread's address shows, since two Threads
    // may share a title. A Thread the Agent cannot read is named by its id alone.
    approval: ({ threadId, topic }, recorded): Effect.Effect<ApprovalText> =>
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
            request: `Move ${thread} to ${approvalArgument(name)}?${ownersTopic(recorded, filing)}`,
            approve: 'Move it',
            deny: 'Leave it',
          };
        },
      ),
  });
}

/**
 * What the check of `rename_thread` reads of the Thread `filing`: it raises a
 * rename of a title the owner gave to any other title the store would accept.
 */
function titleCheck(filing: ThreadFiling, title: string): OwnerChoiceCheck {
  const wanted = title.trim();
  return {
    choice: 'title',
    value: filing.title,
    byOwner: filing.titleByOwner,
    raised: filing.titleByOwner && isSingleLineName(wanted) && wanted !== filing.title,
  };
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
      'One line of 1 to 80 characters. Renaming a Thread whose title the owner gave asks the owner first; ' +
      'read_thread and list_threads show which (ownerTitled).',
    toolClass: 'reversible-scoped',
    input: Schema.Struct({ title: Schema.String.annotate({ description: 'The new title.' }) }),
    check: ({ title }) =>
      Effect.map(store.threadFiling({ agentName, threadId }), (found) =>
        Option.getOrNull(Option.map(found, (filing) => titleCheck(filing, title))),
      ),
    // A rename the owner did not approve that the check would raise now fails.
    run: ({ title }, recorded, approved) =>
      Effect.gen(function* () {
        const found = yield* store.threadFiling({ agentName, threadId });
        if (!approved && Option.exists(found, (filing) => titleCheck(filing, title).raised)) {
          return yield* new ToolError({ message: changedWhileWaiting.title });
        }
        const principal = yield* store.runPrincipal(runId);
        if (Option.isNone(principal)) {
          return yield* new ToolError({
            message: 'This Run has no Principal, so it cannot rename its Thread.',
          });
        }
        // Filing belongs to the owner's chat; a Schedule never files Threads.
        if (principal.value.kind !== 'owner') {
          return yield* new ToolError({
            message: 'Only a Run in the owner’s chat can rename its Thread.',
          });
        }
        const events = yield* store.execute({
          _tag: 'RenameThread',
          agentId: agentName,
          threadId,
          principal: principal.value,
          title,
          source: 'agent',
          ...(recorded?.choice === 'title' && { expectedTitle: recorded.value }),
        });
        return { title: title.trim(), renamed: events.length > 0 };
      }).pipe(Effect.mapError(refusedAgainst(recorded))),
    approval: ({ title }, recorded) => ({
      request:
        `Rename this Thread to “${approvalArgument(title)}”?` +
        (recorded?.choice === 'title' && recorded.byOwner
          ? ` You titled it “${approvalArgument(recorded.value)}”.`
          : ''),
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
