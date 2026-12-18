// Test tools the tool loop and recovery tests share: a read and a
// consequential tool, each running `run` when called. No test runner imports
// here, so a child process can load this file too.
import { Effect, Schema, Stream } from 'effect';
import { policyInForce, readPolicy } from '../../src/policy.ts';
import type { PolicyInForce } from '../../src/policy.ts';
import { ThreadStore } from '../../src/thread-store/store.ts';
import { defineTool } from '../../src/tools.ts';

/**
 * The ids Odin gives tool calls, fixed for a test: `odin-call-1`, then
 * `odin-call-2`, and so on. Each call of this function starts a new count.
 */
export function toolCallIds(): () => string {
  let made = 0;
  return () => {
    made += 1;
    return `odin-call-${made}`;
  };
}

/**
 * Records `policy` as the table in force, as the server's setup records the
 * file's table. It records nothing when `policy` is already in force.
 */
export const recordPolicy = (policy: PolicyInForce) =>
  Effect.flatMap(ThreadStore, (store) =>
    store.execute({
      _tag: 'RecordPolicyTable',
      tableId: policy.id,
      table: policy.table,
      source: 'file',
    }),
  );

/** `run` with `policy` recorded as the table in force before it starts. */
export const underPolicy = <A, E, R>(policy: PolicyInForce, run: Stream.Stream<A, E, R>) =>
  Stream.unwrap(Effect.as(recordPolicy(policy), run));

/** A Policy that lets the owner's consequential calls run without review, so a test can run one. */
export const allowConsequential = policyInForce(
  readPolicy({ rules: [{ principal: 'owner', toolClass: 'consequential', outcome: 'allow' }] }),
);

/** A Policy that pins send_note to ask the owner before it runs. */
export const asksForNotes = policyInForce(
  readPolicy({ rules: [{ tool: 'send_note', outcome: 'ask' }] }),
);

/** A read tool: looks a word up in the glossary. */
export function lookupWord(run: (word: string) => Effect.Effect<unknown>) {
  return defineTool({
    name: 'lookup_word',
    description: 'Look a word up in the glossary.',
    toolClass: 'read',
    input: Schema.Struct({ word: Schema.String }),
    run: ({ word }) => run(word),
    approval: ({ word }) => ({
      request: `Look up “${word}” in the glossary?`,
      approve: 'Look it up',
      deny: 'Don’t look it up',
    }),
  });
}

/** A consequential tool: sends a note to someone. */
export function sendNote(run: (note: string) => Effect.Effect<unknown>) {
  return defineTool({
    name: 'send_note',
    description: 'Send a note.',
    toolClass: 'consequential',
    input: Schema.Struct({ note: Schema.String }),
    run: ({ note }) => run(note),
    approval: ({ note }) => ({
      request: `Send the note “${note}”?`,
      approve: 'Send it',
      deny: 'Don’t send it',
    }),
  });
}
