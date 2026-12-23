import { callerNameProblem } from '@odin/core/callers/name';
import { Schema } from 'effect';
import { useCallback, useEffect, useState } from 'react';
import { CallersView } from '../../../callers-api.ts';
import type { CallerChange, CallerView, PairingRequest } from '../../../callers-api.ts';
import { explanation } from '../../chat/use-threads.ts';

// The Callers section's state (apps/odin/DESIGN.md, "Callers"): the Callers
// and waiting requests, polled while Settings is open, and the owner's
// drafts. It lives as long as the chat page, so a draft survives leaving the
// section and goes on reload.

const decodeView = Schema.decodeUnknownSync(CallersView);
const isExplanation = Schema.is(Schema.Struct({ error: Schema.String }));

/** Reads the Callers, after making `change` when there is one; rejects with the server's sentence. */
async function callCallers(options: { signal?: AbortSignal; change?: CallerChange }) {
  const response = await fetch('/api/callers', {
    cache: 'no-store',
    ...(options.signal && { signal: options.signal }),
    ...(options.change && {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(options.change),
    }),
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(
      isExplanation(body) ? body.error : `The server returned ${response.status}. Try again.`,
    );
  }
  return decodeView(body);
}

/** The owner's edits to a waiting request. */
interface ApprovalDraft {
  readonly name: string;
  /** The tools ticked, or undefined until the owner changes a tick. */
  readonly tools?: ReadonlyArray<string>;
  /** The revision of the Caller with this name that the ticks started from, or null for none. */
  readonly revision: number | null;
}

/** The owner's edit of a Caller's tools, from the revision it was made at. */
interface ToolsDraft {
  readonly tools: ReadonlyArray<string>;
  readonly revision: number;
}

/** Where a change to one request or Caller stands. */
export type CallerSave =
  | { readonly kind: 'pending' }
  | { readonly kind: 'refused'; readonly error: string }
  | { readonly kind: 'paired' | 'saved'; readonly at: string };

/** A waiting request as its approval page shows it. */
export interface ApprovalForm {
  readonly name: string;
  readonly tools: ReadonlyArray<string>;
  /** The Caller that has this name, whose key the approval replaces. */
  readonly replaces: CallerView | undefined;
  /** Why the name cannot be used. */
  readonly problem: string | undefined;
}

const without = <T>(map: ReadonlyMap<string, T>, key: string) => {
  const next = new Map(map);
  next.delete(key);
  return next;
};
const sameTools = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && a.every((tool) => b.includes(tool));

/** `onPaired` runs after a pairing, for what lists the Callers elsewhere. */
export function useCallers({
  enabled,
  onPaired,
}: {
  readonly enabled: boolean;
  readonly onPaired: () => void;
}) {
  const [view, setView] = useState<CallersView>();
  const [loadError, setLoadError] = useState<string>();
  const [generation, setGeneration] = useState(0);
  const [approvals, setApprovals] = useState<ReadonlyMap<string, ApprovalDraft>>(new Map());
  const [edits, setEdits] = useState<ReadonlyMap<string, ToolsDraft>>(new Map());
  const [saves, setSaves] = useState<ReadonlyMap<string, CallerSave>>(new Map());
  const refresh = useCallback(() => setGeneration((value) => value + 1), []);

  // The view goes when Settings closes: an old one would call a request made since then expired.
  useEffect(() => (enabled ? () => setView(undefined) : undefined), [enabled]);
  useEffect(() => {
    if (!enabled) {
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    async function load() {
      try {
        const next = await callCallers({ signal });
        if (signal.aborted) {
          return;
        }
        setView(next);
        setLoadError(undefined);
      } catch (error) {
        if (signal.aborted) {
          return;
        }
        setLoadError(explanation(error));
      }
      timer = window.setTimeout(() => void load(), 1500);
    }
    void load();
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [enabled, generation, refresh]);

  const setSave = (key: string, save: CallerSave) => setSaves((old) => new Map(old).set(key, save));

  /** Makes `change`, keeping how it stands under `key`. Answers whether it was made. */
  async function send(key: string, change: CallerChange): Promise<boolean> {
    if (saves.get(key)?.kind === 'pending') {
      return false;
    }
    setSave(key, { kind: 'pending' });
    try {
      setView(await callCallers({ change }));
      setSaves((old) => without(old, key));
      return true;
    } catch (error) {
      setSave(key, { kind: 'refused', error: explanation(error) });
      return false;
    } finally {
      // A poll that began before the change must not bring the old view back.
      refresh();
    }
  }

  const callerNamed = (name: string) => view?.callers.find((caller) => caller.name === name);

  function approvalForm(request: PairingRequest): ApprovalForm {
    const draft = approvals.get(request.id);
    const name = draft?.name ?? request.name;
    const replaces = callerNamed(name);
    return {
      name,
      replaces,
      // Until the owner changes a tick, the ticks are what the named Caller has.
      tools: draft?.tools ?? replaces?.tools ?? [],
      problem: callerNameProblem(name),
    };
  }

  function editApproval(
    request: PairingRequest,
    change: Partial<Pick<ApprovalDraft, 'name' | 'tools'>>,
  ) {
    setApprovals((old) => {
      const before = old.get(request.id);
      const draft = { name: request.name, ...before, ...change };
      // Another tick keeps the revision the first one was made at.
      const revision =
        before?.tools && change.name === undefined
          ? before.revision
          : (callerNamed(draft.name)?.revision ?? null);
      return new Map(old).set(request.id, { ...draft, revision });
    });
    setSaves((old) => without(old, request.id));
  }

  /** Approves `request` as its page shows it. Answers the new Caller's name, or undefined when refused. */
  async function approve(request: PairingRequest): Promise<string | undefined> {
    const { name, tools, replaces } = approvalForm(request);
    const { id } = request;
    const revision = replaces?.revision ?? null;
    const draft = approvals.get(id);
    // Ticks made before the Caller changed could give back a tool taken away since.
    if (draft?.tools && draft.revision !== revision) {
      setApprovals((old) => new Map(old).set(id, { ...draft, revision }));
      setSave(id, {
        kind: 'refused',
        error: `${name} changed after you chose these tools. Check the ticks, then approve again.`,
      });
      return undefined;
    }
    const made = await send(id, {
      action: 'approve',
      id,
      name,
      tools,
      replaces: revision,
    });
    if (!made) {
      return undefined;
    }
    setApprovals((old) => without(old, id));
    setSave(name, { kind: 'paired', at: new Date().toISOString() });
    onPaired();
    return name;
  }

  const decline = ({ id }: PairingRequest) => send(id, { action: 'decline', id });

  function editTools(caller: CallerView, tools: ReadonlyArray<string>) {
    setEdits((old) => {
      const revision = old.get(caller.name)?.revision ?? caller.revision;
      return revision === caller.revision && sameTools(tools, caller.tools)
        ? without(old, caller.name)
        : new Map(old).set(caller.name, { tools, revision });
    });
    setSaves((old) => without(old, caller.name));
  }

  function discardTools(name: string) {
    setEdits((old) => without(old, name));
    setSaves((old) => without(old, name));
  }

  async function saveTools(name: string) {
    const draft = edits.get(name);
    if (draft && (await send(name, { action: 'tools', name, ...draft }))) {
      setEdits((old) => without(old, name));
      setSave(name, { kind: 'saved', at: new Date().toISOString() });
    }
  }

  /** Revokes a Caller's key; rejects with the server's sentence. */
  async function revoke(name: string) {
    try {
      setView(await callCallers({ change: { action: 'revoke', name } }));
      discardTools(name);
    } finally {
      refresh();
    }
  }

  return {
    view,
    loadError,
    refresh,
    edits,
    saves,
    approvalForm,
    editApproval,
    approve,
    decline,
    editTools,
    discardTools,
    saveTools,
    revoke,
  };
}
export type CallersState = ReturnType<typeof useCallers>;
