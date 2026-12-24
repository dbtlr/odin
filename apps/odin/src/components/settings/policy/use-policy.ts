import { useCallback, useEffect, useState } from 'react';
import type {
  PolicyRule,
  PolicyView,
  ReadableEntry,
  RulePrincipal,
  UnreadableEntry,
  Verdict,
} from '../../../policy-api.ts';
import { fetchPolicy, fetchVerdicts, savePolicy } from './api.ts';
import { isUnreadable, sentenceText, toolSubject } from './words.ts';
import type { RuleValue } from './words.ts';

// The Policy page's state (apps/odin/DESIGN.md, "Policy"): the table in
// force, the owner's draft of the whole list and its save. It lives as long
// as the chat page, so a draft survives leaving the page and goes on reload.

export type DraftEntry =
  | {
      readonly kind: 'rule';
      readonly key: string;
      /** The saved rule this one edits; null for a new rule. */
      readonly origin: ReadableEntry | null;
      readonly value: RuleValue;
    }
  | {
      readonly kind: 'unreadable';
      readonly key: string;
      readonly entry: UnreadableEntry;
      /** Set once the owner removes it: it goes when the draft is saved. */
      readonly removed: boolean;
    };

export interface PolicyDraft {
  /** The id of the table the draft edits, so a save from a stale one is refused. */
  readonly revision: string;
  readonly base: PolicyView['rules'];
  readonly entries: ReadonlyArray<DraftEntry>;
  /** Set when the server refused a save because the table changed elsewhere; only Discard helps. */
  readonly stale: boolean;
}

export type PolicySave =
  | { readonly kind: 'pending' }
  | { readonly kind: 'saved'; readonly at: string }
  | {
      readonly kind: 'refused';
      readonly reason: 'stale' | 'rule' | 'unreachable';
      readonly error: string;
      /** The draft entry the server named, for a rule it cannot read. */
      readonly key?: string;
    };

/** Where a rule was made from: the owner's chat, one Schedule's private execution history, or a Caller's Request. */
export type RuleFor = 'owner' | { readonly schedule: string } | { readonly caller: string };

const valueOf = ({ rule: _, ...value }: ReadableEntry): RuleValue => value;

function entriesOf(rules: PolicyView['rules']): ReadonlyArray<DraftEntry> {
  return rules.map((entry, index) =>
    isUnreadable(entry)
      ? { kind: 'unreadable', key: `saved-${index}`, entry, removed: false }
      : { kind: 'rule', key: `saved-${index}`, origin: entry, value: valueOf(entry) },
  );
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Whether `draft` would save something other than the table it was made from. */
function changed(draft: PolicyDraft): boolean {
  const kept = draft.entries.map((entry) =>
    entry.kind === 'rule' ? entry.value : entry.removed ? null : entry.entry,
  );
  const base = draft.base.map((entry) => (isUnreadable(entry) ? entry : valueOf(entry)));
  return !same(kept, base);
}

/** Whether a draft rule differs from the saved rule it edits. */
export function edited(entry: DraftEntry & { kind: 'rule' }): boolean {
  return entry.origin === null || !same(entry.value, valueOf(entry.origin));
}

/** Why Save is off before it reaches the server, or nothing when it can save. */
export function blockedReason(draft: PolicyDraft): string | undefined {
  const unreadable = draft.entries.find(
    (entry): entry is DraftEntry & { kind: 'unreadable' } =>
      entry.kind === 'unreadable' && !entry.removed,
  );
  if (unreadable) {
    return unreadable.entry.rule === null
      ? 'Remove the policy section that can’t be read to save.'
      : `Remove or replace rule ${unreadable.entry.rule} to save.`;
  }
  const open = draft.entries.find(
    (entry) => entry.kind === 'rule' && entry.value.outcome === undefined,
  );
  if (open?.kind === 'rule') {
    return `Choose what happens for ${sentenceText([toolSubject(open.value)])} to save.`;
  }
  return undefined;
}

/** The rules a draft saves, in the configuration file's format. */
function rulesOf(draft: PolicyDraft): ReadonlyArray<PolicyRule & { readonly key: string }> {
  return draft.entries.flatMap((entry) =>
    entry.kind === 'rule' && entry.value.outcome !== undefined
      ? [{ ...entry.value, outcome: entry.value.outcome, key: entry.key }]
      : [],
  );
}

let nextKey = 0;
const newKey = () => `new-${(nextKey += 1)}`;

export function usePolicy() {
  const [view, setView] = useState<PolicyView>();
  const [loadError, setLoadError] = useState<string>();
  const [draft, setDraft] = useState<PolicyDraft>();
  const [save, setSave] = useState<PolicySave>();
  const [open, setOpen] = useState<string>();
  const [verdicts, setVerdicts] = useState<ReadonlyArray<Verdict>>();
  const [verdictsError, setVerdictsError] = useState<string>();
  const [generation, setGeneration] = useState(0);
  const reload = useCallback(() => setGeneration((value) => value + 1), []);

  useEffect(() => {
    if (generation === 0) {
      return;
    }
    const controller = new AbortController();
    fetchPolicy(controller.signal).then(
      (next) => {
        if (!controller.signal.aborted) {
          setView(next);
          setLoadError(undefined);
        }
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setLoadError(error instanceof Error ? error.message : 'Could not load the Policy.');
        }
      },
    );
    return () => controller.abort();
  }, [generation]);

  const loadVerdicts = useCallback(() => {
    const controller = new AbortController();
    fetchVerdicts(controller.signal).then(
      (next) => {
        if (!controller.signal.aborted) {
          setVerdicts(next);
          setVerdictsError(undefined);
        }
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setVerdictsError(error instanceof Error ? error.message : 'Could not load the verdicts.');
        }
      },
    );
    return () => controller.abort();
  }, []);

  /** Applies `change` to the draft, starting one from the table in force; an edit back to it drops the draft. */
  function change(update: (entries: ReadonlyArray<DraftEntry>) => ReadonlyArray<DraftEntry>) {
    setDraft((old) => {
      const shown = view;
      if (!old && !shown) {
        return old;
      }
      const start = old ?? {
        revision: shown?.revision ?? '',
        base: shown?.rules ?? [],
        entries: entriesOf(shown?.rules ?? []),
        stale: false,
      };
      const next = { ...start, entries: update(start.entries) };
      return changed(next) || next.stale ? next : undefined;
    });
    setSave((old) => (old?.kind === 'refused' && old.reason === 'stale' ? old : undefined));
  }

  const entries = draft?.entries ?? (view ? entriesOf(view.rules) : []);

  function edit(key: string, value: RuleValue) {
    change((list) =>
      list.map((entry) =>
        entry.key === key && entry.kind === 'rule' ? { ...entry, value } : entry,
      ),
    );
  }

  function remove(key: string) {
    change((list) =>
      list.flatMap((entry) => {
        if (entry.key !== key) {
          return [entry];
        }
        return entry.kind === 'unreadable' ? [{ ...entry, removed: true }] : [];
      }),
    );
    setOpen((old) => (old === key ? undefined : old));
  }

  function restore(key: string) {
    change((list) =>
      list.map((entry) =>
        entry.key === key && entry.kind === 'unreadable' ? { ...entry, removed: false } : entry,
      ),
    );
  }

  function add(value: RuleValue = { principal: 'owner' }) {
    const key = newKey();
    change((list) => [...list, { kind: 'rule', key, origin: null, value }]);
    setOpen(key);
    return key;
  }

  function replace(key: string) {
    remove(key);
    return add();
  }

  /**
   * Opens a new rule for `tool` and the Principal `principal`, with no
   * outcome yet. A new rule for the same tool and Principal that still has
   * no outcome opens again instead of a second one.
   */
  function makeRule(tool: string, principal: RuleFor): string | undefined {
    if (!view) {
      return undefined;
    }
    const who: RulePrincipal = principal;
    const waiting = entries.find(
      (entry) =>
        entry.kind === 'rule' &&
        entry.origin === null &&
        entry.value.outcome === undefined &&
        entry.value.tool === tool &&
        same(entry.value.principal, who),
    );
    if (waiting) {
      setOpen(waiting.key);
      return waiting.key;
    }
    return add({ principal: who, tool });
  }

  function discard() {
    setDraft(undefined);
    setSave(undefined);
    setOpen(undefined);
    reload();
  }

  async function saveDraft() {
    if (!draft || draft.stale || blockedReason(draft) || save?.kind === 'pending') {
      return;
    }
    const rules = rulesOf(draft);
    setSave({ kind: 'pending' });
    const outcome = await savePolicy(
      draft.revision,
      rules.map(({ key: _, ...rule }) => rule),
    );
    switch (outcome.kind) {
      case 'saved':
        setView(outcome.view);
        setDraft(undefined);
        setOpen(undefined);
        setSave({ kind: 'saved', at: new Date().toISOString() });
        return;
      case 'stale':
        setDraft((old) => old && { ...old, stale: true });
        setSave({ kind: 'refused', reason: 'stale', error: outcome.error });
        return;
      case 'refused': {
        const key = outcome.rule === undefined ? undefined : rules[outcome.rule - 1]?.key;
        setSave(
          key === undefined
            ? { kind: 'refused', reason: 'rule', error: outcome.error }
            : { kind: 'refused', reason: 'rule', error: outcome.error, key },
        );
        if (key !== undefined) {
          setOpen(key);
        }
        return;
      }
      case 'unreachable':
        setSave({ kind: 'refused', reason: 'unreachable', error: outcome.error });
        return;
    }
  }

  return {
    view,
    loadError,
    draft,
    entries,
    save,
    open,
    setOpen,
    verdicts,
    verdictsError,
    loadVerdicts,
    reload,
    edit,
    remove,
    restore,
    add,
    replace,
    makeRule,
    discard,
    saveDraft,
  };
}
export type PolicyState = ReturnType<typeof usePolicy>;
