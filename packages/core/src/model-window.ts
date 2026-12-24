import type { ModelMessage } from '@tanstack/ai';
import { Option, Schema } from 'effect';
import { configuredProviders, ProviderModel } from './agent-config.ts';
import type { OdinConfig } from './agent-config.ts';

// How much a model can hold, and how much of that a text takes. The windows
// come from the `compaction` section of the config, for Compaction and for
// memory consolidation.

/** A provider-independent estimate. */
export const estimateTokens = (text: string) => Math.ceil(Buffer.byteLength(text) / 4);

/** The share of the window that a request made of several parts may fill. The
 * rest is room for the answer and for text that takes more tokens than the
 * estimate gives it. */
export const requestShare = 0.75;

/** Images consume visual tokens rather than the tokens of their base64
 * encoding. Allow for framing on every message. */
export function messageTokens(message: ModelMessage): number {
  const { content, ...metadata } = message;
  const body =
    typeof content === 'string'
      ? estimateTokens(content)
      : (content ?? []).reduce(
          (size, part) =>
            size + (part.type === 'image' ? 1600 : estimateTokens(JSON.stringify(part))),
          0,
        );
  return estimateTokens(JSON.stringify(metadata)) + body + 4;
}

const tokens = Schema.Int.check(Schema.isGreaterThan(0));
const selection = {
  ...ProviderModel.fields,
  model: ProviderModel.fields.model.check(Schema.isTrimmed()),
};
const settings = Schema.Struct({
  fallbackWindow: Schema.optionalKey(tokens),
  windows: Schema.optionalKey(Schema.Array(Schema.Struct({ ...selection, tokens }))),
  model: Schema.optionalKey(Schema.Struct(selection)),
});
const decode = Schema.decodeUnknownOption(settings, { onExcessProperty: 'error' });

// Runs share a loaded configuration. Repeating the same warning on every Run
// would bury failures for servers that rely on the fallback window.
const warnings = new WeakMap<Pick<OdinConfig, 'compaction'>, Set<string>>();
function warnOnce(config: Pick<OdinConfig, 'agent' | 'providers' | 'compaction'>, message: string) {
  const logged = warnings.get(config) ?? new Set<string>();
  if (!logged.has(message)) {
    console.error(message);
    logged.add(message);
    warnings.set(config, logged);
  }
}

/** The `compaction` section, or nothing when it is absent or unreadable. */
export function compactionSettings(config: Pick<OdinConfig, 'agent' | 'providers' | 'compaction'>) {
  if (config.compaction === undefined) {
    return;
  }
  const read = Option.getOrUndefined(decode(config.compaction));
  const providers = configuredProviders(config);
  const endpoint = providers.find((p) => p.name === read?.model?.provider);
  const windows = new Set<string>();
  const invalidWindow = read?.windows?.some(({ provider, model }) => {
    const key = JSON.stringify([provider, model]);
    if (windows.has(key) || !providers.some((p) => p.name === provider)) {
      return true;
    }
    windows.add(key);
    return false;
  });
  if (!read || invalidWindow || (read.model && !endpoint)) {
    warnOnce(
      config,
      'Invalid compaction section. Using defaults. Check provider names, model ids and positive integer window sizes in docs/configuration.md.',
    );
    return;
  }
  const override = read.model && endpoint ? { ...endpoint, model: read.model.model } : undefined;
  return { windows: read.windows, fallbackWindow: read.fallbackWindow, override };
}

/** The total context capacity in tokens of one provider’s model. */
export function modelWindow(
  config: Pick<OdinConfig, 'agent' | 'providers' | 'compaction'>,
  { provider, model }: { readonly provider: string; readonly model: string },
): number {
  const settings = compactionSettings(config);
  const entry = settings?.windows?.find(
    (window) => window.provider === provider && window.model === model,
  );
  const capacity = entry?.tokens ?? settings?.fallbackWindow ?? 128_000;
  if (entry === undefined) {
    warnOnce(
      config,
      `No window configured for ${provider} / ${model}. Odin assumes ${capacity} tokens. Check compaction.windows.`,
    );
  }
  return capacity;
}
