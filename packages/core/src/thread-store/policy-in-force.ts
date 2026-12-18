import { Data, Effect, Option } from 'effect';
import type { Schema } from 'effect';
import {
  defaultRows,
  ownerTable,
  policyFileDiffers,
  policyInForce,
  policyWarnings,
  readPolicy,
  sameDefaults,
  sameRules,
} from '../policy.ts';
import type { CommandRejected } from './decider.ts';
import { ThreadStore, StoreError } from './store.ts';
import type { RecordedPolicyTable } from './store.ts';

// The configuration file sets the Policy's table up once, and the Thread store
// owns it after that (ADR-0003, docs/thread-store.md, "The Policy's records").

/**
 * Sets up the Policy as the Odin server opens its Thread store, before it
 * recovers any Run. A store with no table records the file's `section`. A
 * store with a table keeps it, and warns when the file has a policy section
 * whose rules differ from the stored ones. Either way the stored rules are
 * recorded again under the server's default rows when those changed, and
 * each stored rule the server cannot read warns.
 */
export function setUpPolicy(
  section: Schema.Json | undefined,
): Effect.Effect<void, StoreError | CommandRejected, ThreadStore> {
  return Effect.gen(function* () {
    const store = yield* ThreadStore;
    const stored = yield* store.policyTable;
    if (Option.isNone(stored)) {
      const policy = policyInForce(readPolicy(section));
      warnAll(policyWarnings(policy.table));
      yield* store.execute({
        _tag: 'RecordPolicyTable',
        tableId: policy.id,
        table: policy.table,
        source: 'file',
      });
      return;
    }
    const { table } = stored.value;
    if (section !== undefined && !sameRules(readPolicy(section), table)) {
      warnAll([policyFileDiffers]);
    }
    warnAll(policyWarnings(table));
    const current = { ...table, defaults: defaultRows };
    if (!sameDefaults(table, current)) {
      const policy = policyInForce(current);
      yield* store.execute({
        _tag: 'RecordPolicyTable',
        tableId: policy.id,
        table: policy.table,
        source: 'server',
      });
    }
  });
}

/** Logged as errors, as every configuration warning is, so they show at start. */
function warnAll(warnings: ReadonlyArray<string>): void {
  for (const warning of warnings) {
    console.error(warning);
  }
}

/** Why a save of the Policy recorded nothing: it edited an older table, or a rule cannot be read. */
export type PolicySaveRefusal =
  | { readonly kind: 'stale' }
  | {
      readonly kind: 'unreadable';
      /** The rule's place in the list saved, counted from 1. */
      readonly rule: number;
      readonly problem: string;
    };

/** A save of the Policy the store refused. `message` is the sentence the owner is shown. */
export class PolicySaveRefused extends Data.TaggedError('PolicySaveRefused')<{
  readonly refusal: PolicySaveRefusal;
  readonly message: string;
}> {}

/**
 * Saves the owner's rules from the Policy page (docs/thread-store.md,
 * "Editing the Policy"): `revision` is the id of the table the page loaded,
 * and `rules` the whole list in the configuration file's format. Answers the
 * table in force after the save, which is unchanged when the rules are.
 */
export function savePolicy({
  revision,
  rules,
}: {
  readonly revision: string;
  readonly rules: ReadonlyArray<Schema.Json>;
}): Effect.Effect<RecordedPolicyTable, PolicySaveRefused | StoreError, ThreadStore> {
  return Effect.gen(function* () {
    const store = yield* ThreadStore;
    yield* store.execute({ _tag: 'SavePolicyTable', revision, rules }).pipe(
      Effect.catchTag('CommandRejected', (rejected) => {
        const built = ownerTable(rules);
        if (rejected.rule === 'UnreadablePolicyRule' && built.kind === 'unreadable') {
          const { kind, rule, problem } = built;
          return Effect.fail(
            new PolicySaveRefused({ refusal: { kind, rule, problem }, message: rejected.message }),
          );
        }
        return rejected.rule === 'StalePolicyTable'
          ? Effect.fail(
              new PolicySaveRefused({ refusal: { kind: 'stale' }, message: rejected.message }),
            )
          : Effect.die(rejected);
      }),
    );
    const saved = yield* store.policyTable;
    if (Option.isNone(saved)) {
      return yield* new StoreError({ message: 'Thread store: no Policy table is recorded.' });
    }
    return saved.value;
  });
}
