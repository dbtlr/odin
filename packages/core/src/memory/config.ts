import { Option, Schema } from 'effect';
import { configuredProviders, ProviderModel } from '../agent-config.ts';
import type { OdinConfig } from '../agent-config.ts';

const MemorySettings = Schema.Struct({
  provider: Schema.optionalKey(Schema.Literal('markdown')),
  model: Schema.optionalKey(ProviderModel),
});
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
  if (
    !settings ||
    (settings.model &&
      !configuredProviders(config).some((p) => p.name === settings.model?.provider))
  ) {
    return {
      warning:
        'Memory is disabled. Check memory.provider (markdown) and memory.model (a configured provider and model id) and restart Odin.',
    };
  }
  return { settings: { provider: 'markdown', ...settings } };
}
