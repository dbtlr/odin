import { Effect } from 'effect';
import { policyWarnings } from '../policy.ts';
import type { PolicyInForce } from '../policy.ts';
import type { CommandRejected } from './decider.ts';
import { ThreadStore } from './store.ts';
import type { StoreError } from './store.ts';

/**
 * Puts `policy` in force as the Odin server starts (ADR-0003): warns of each
 * rule it could not read, naming the rule and what is wrong, and records the
 * table in the Thread store when it differs from the last one recorded.
 */
export function putPolicyInForce(
  policy: PolicyInForce,
): Effect.Effect<void, StoreError | CommandRejected, ThreadStore> {
  return Effect.gen(function* () {
    // Logged as errors, as every configuration warning is, so they show at start.
    for (const warning of policyWarnings(policy.table)) {
      console.error(warning);
    }
    const store = yield* ThreadStore;
    yield* store.execute({ _tag: 'RecordPolicyTable', tableId: policy.id, table: policy.table });
  });
}
