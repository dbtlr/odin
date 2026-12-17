import { Option, Schema } from 'effect';
import {
  configuredProviders,
  isEnvVarName,
  isPlainHttpUrl,
  ProviderModel,
} from '../agent-config.ts';
import type { OdinConfig } from '../agent-config.ts';

const Markdown = Schema.Struct({
  provider: Schema.optionalKey(Schema.Literal('markdown')),
  model: Schema.optionalKey(ProviderModel),
});
const Hindsight = Schema.Struct({
  provider: Schema.Literal('hindsight'),
  baseURL: Schema.String.check(isPlainHttpUrl, Schema.isPattern(/^[^?#]+$/u)),
  bank: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]+$/u)),
  apiKeyEnv: Schema.optionalKey(Schema.String.check(isEnvVarName)),
});
export type HindsightSettings = typeof Hindsight.Type;
const MemorySettings = Schema.Union([Markdown, Hindsight]);
const decode = Schema.decodeUnknownOption(MemorySettings, { onExcessProperty: 'error' });

interface ConfiguredMemory {
  readonly settings?: typeof MemorySettings.Type;
  readonly warning?: string;
}

export function configuredMemory(config: OdinConfig): ConfiguredMemory {
  if (config.memory === false) {
    return {};
  }
  const settings = Option.getOrUndefined(decode(config.memory === undefined ? {} : config.memory));
  if (settings?.provider === 'hindsight') {
    return { settings };
  }
  if (
    !settings ||
    (settings.model &&
      !configuredProviders(config).some((p) => p.name === settings.model?.provider))
  ) {
    return {
      warning:
        'Memory provider disabled. Check memory.provider, Markdown model or Hindsight baseURL, bank and apiKeyEnv, then restart Odin.',
    };
  }
  return { settings: { provider: 'markdown', ...settings } };
}
