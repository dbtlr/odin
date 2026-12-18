// The browser side of the Policy API (docs/thread-store.md, "Editing the Policy").
import { Schema } from 'effect';
import { PolicyView, VerdictsView } from '../../../policy-api.ts';
import type { PolicyRule } from '../../../policy-api.ts';

const decodeView = Schema.decodeUnknownSync(PolicyView);
const decodeVerdicts = Schema.decodeUnknownSync(VerdictsView);
const isProblem = Schema.is(
  Schema.Struct({ error: Schema.String, rule: Schema.optional(Schema.Number) }),
);
const unreachable = 'Could not reach the Odin server. Check the connection and try again.';

async function problemOf(response: Response) {
  const body: unknown = await response.json().catch(() => null);
  return isProblem(body) ? body : { error: `The server returned ${response.status}. Try again.` };
}

async function read<A>(url: string, decode: (body: unknown) => A, signal?: AbortSignal) {
  const response = await fetch(url, { signal, cache: 'no-store' }).catch(() => {
    throw new Error(unreachable);
  });
  if (!response.ok) {
    throw new Error((await problemOf(response)).error);
  }
  return decode(await response.json());
}

export const fetchPolicy = (signal?: AbortSignal) => read('/api/policy', decodeView, signal);
export const fetchVerdicts = (signal?: AbortSignal) =>
  read('/api/policy/verdicts', decodeVerdicts, signal).then(({ verdicts }) => verdicts);

export type PolicySaveOutcome =
  | { readonly kind: 'saved'; readonly view: PolicyView }
  | { readonly kind: 'stale'; readonly error: string }
  | { readonly kind: 'refused'; readonly error: string; readonly rule?: number }
  | { readonly kind: 'unreachable'; readonly error: string };

export async function savePolicy(
  revision: string,
  rules: ReadonlyArray<PolicyRule>,
): Promise<PolicySaveOutcome> {
  let response: Response;
  try {
    response = await fetch('/api/policy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision, rules }),
    });
  } catch {
    return { kind: 'unreachable', error: unreachable };
  }
  if (response.ok) {
    try {
      return { kind: 'saved', view: decodeView(await response.json()) };
    } catch {
      return { kind: 'unreachable', error: 'The server sent a Policy this page cannot read.' };
    }
  }
  const problem = await problemOf(response);
  if (response.status === 409) {
    return { kind: 'stale', error: problem.error };
  }
  return problem.rule === undefined
    ? { kind: 'refused', error: problem.error }
    : { kind: 'refused', error: problem.error, rule: problem.rule };
}
