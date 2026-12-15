import { randomUUID } from 'node:crypto';
import { ThreadStore } from '@odin/core';
import type { Command } from '@odin/core';
import { Context, Effect, Option, Schema } from 'effect';
import { FilingEdit } from '../filing.ts';
import { threadStoreFor } from './chat.ts';
import { loadConfig } from './config.ts';

const decode = Schema.decodeUnknownOption(FilingEdit);
function commandFor(edit: FilingEdit, agentId: string): Command {
  switch (edit.action) {
    case 'create':
      return { _tag: 'CreateTopic', agentId, topicId: randomUUID(), name: edit.name };
    case 'rename':
      return {
        _tag: 'RenameTopic',
        agentId,
        topicId: edit.topicId,
        revision: edit.revision,
        name: edit.name,
      };
    case 'remove':
      return { _tag: 'RemoveTopic', agentId, topicId: edit.topicId, revision: edit.revision };
    case 'move':
      return {
        _tag: 'MoveThread',
        agentId,
        threadId: edit.threadId,
        from: edit.from,
        topicId: edit.topicId,
        source: 'owner',
      };
    case 'pin':
      return { _tag: 'SetThreadPin', agentId, threadId: edit.threadId, pinned: edit.pinned };
    case 'settle':
      return { _tag: 'SettleThread', agentId, threadId: edit.threadId };
    case 'return':
      return {
        _tag: 'ReturnThread',
        agentId,
        threadId: edit.threadId,
        autoSettledSequence: edit.autoSettledSequence,
      };
    case 'renameThread':
      return {
        _tag: 'RenameThread',
        agentId,
        threadId: edit.threadId,
        principal: { kind: 'owner' },
        title: edit.title,
        source: 'owner',
      };
  }
}
export function respondToFiling(request: Request) {
  return Effect.gen(function* () {
    const edit = decode(yield* Effect.promise(() => request.json().catch(() => null)));
    if (Option.isNone(edit)) {
      return Response.json({ error: 'Choose a valid Topic or Thread action.' }, { status: 400 });
    }
    const store = Context.get(yield* threadStoreFor(yield* loadConfig), ThreadStore);
    const id = yield* store.hostedId;
    if (Option.isNone(id)) {
      return Response.json({ error: 'The Agent has no settings.' }, { status: 500 });
    }
    const command = commandFor(edit.value, id.value);
    yield* store.execute(command);
    return Response.json(command._tag === 'CreateTopic' ? { topicId: command.topicId } : {});
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed(
        Response.json(
          { error: error.message },
          { status: error._tag === 'CommandRejected' ? 409 : 500 },
        ),
      ),
    ),
  );
}
