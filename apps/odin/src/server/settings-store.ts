import { resolveAgentIdentity, StoreError } from '@odin/core';
import type { AgentSection, OdinConfig, AgentConfig, PhraseLists, ThreadStore } from '@odin/core';
import { Effect, Option } from 'effect';

type Value<K extends AgentSection['kind']> = Extract<AgentSection, { kind: K }>['value'];
export type SavedSettings = { readonly [K in AgentSection['kind']]: Value<K> } & {
  readonly id: string;
  readonly revisions: Record<AgentSection['kind'], string>;
};
type Sections = { [K in AgentSection['kind']]?: Value<K> };
type Store = typeof ThreadStore.Service;

export function providers(config: OdinConfig) {
  const { baseURL, apiKeyEnv } = config.agent.model;
  return [{ name: 'Default', baseURL, apiKeyEnv }, ...(config.providers ?? [])];
}

export function runtimeAgent(config: OdinConfig, saved: SavedSettings): AgentConfig | undefined {
  const provider = providers(config).find((item) => item.name === saved.model.provider);
  if (!provider) {
    return undefined;
  }
  return {
    name: saved.id,
    instructions: saved.instructions,
    model: {
      provider: 'openai-compatible',
      baseURL: provider.baseURL,
      apiKeyEnv: provider.apiKeyEnv,
      model: saved.model.model,
    },
  };
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
export function tooLong(phrase: string) {
  let n = 0;
  for (const _ of segmenter.segment(phrase)) {
    if (++n > 30) {
      return true;
    }
  }
  return false;
}

export function phrasesOf(input: typeof PhraseLists.Type = {}): SavedSettings['phrases'] {
  function list(key: keyof typeof input) {
    return (input[key] ?? []).filter((phrase) => {
      if (tooLong(phrase)) {
        console.error(
          'agent.phrases.' + key + ' contains a phrase longer than 30 characters. Skipping it.',
        );
        return false;
      }
      return phrase.trim() !== '';
    });
  }
  return {
    thinking: list('thinking'),
    replying: list('replying'),
    waiting: list('waiting'),
    'waiting.approval': list('waiting.approval'),
    'waiting.question': list('waiting.question'),
    'waiting.secret': list('waiting.secret'),
  };
}

export function initializeSettings(store: Store, { agent }: OdinConfig) {
  return Effect.gen(function* () {
    if (Option.isSome(yield* store.hostedId)) {
      return;
    }
    const { identity, warnings } = yield* resolveAgentIdentity({ agent, cwd: process.cwd() });
    for (const warning of warnings) {
      console.error(warning);
    }
    const initial = { name: agent.name, color: identity.color };
    const seed: Array<AgentSection> = [
      {
        kind: 'identity',
        value: identity.avatar && agent.avatar ? { ...initial, avatar: agent.avatar } : initial,
      },
      { kind: 'instructions', value: agent.instructions },
      { kind: 'model', value: { provider: 'Default', model: agent.model.model } },
      { kind: 'phrases', value: phrasesOf(agent.phrases) },
    ];
    yield* store.executeAll([
      { _tag: 'ConfigureAgent', agent },
      ...seed.map((section) => ({
        _tag: 'SaveAgentSection' as const,
        agentId: agent.name,
        section,
        revision: null,
      })),
    ]);
  });
}

export function readSettings(store: Store): Effect.Effect<SavedSettings, StoreError> {
  return Effect.gen(function* () {
    const rows = yield* store.sections;
    let id: string | undefined;
    const revisions = { identity: '', instructions: '', model: '', phrases: '' };
    const values: Sections = {};
    for (const { event, eventId } of rows) {
      if (event._tag !== 'AgentSectionSaved') {
        continue;
      }
      id = event.agentId;
      const { section } = event;
      revisions[section.kind] = eventId;
      switch (section.kind) {
        case 'identity':
          values.identity = section.value;
          break;
        case 'instructions':
          values.instructions = section.value;
          break;
        case 'model':
          values.model = section.value;
          break;
        case 'phrases':
          values.phrases = section.value;
          break;
      }
    }
    const { identity, instructions, model, phrases } = values;
    if (!id || !identity || !model || !instructions || !phrases) {
      return yield* new StoreError({
        message: "The Agent's settings are incomplete. Check the Thread store.",
      });
    }
    return { id, identity, instructions, model, phrases, revisions };
  });
}
