import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Data, Duration, Effect, Exit, Result, Schema } from 'effect';

/** The config file read when `ODIN_CONFIG` is not set, relative to the working directory. */
export const defaultConfigFile = 'odin.config.json';

/** A configuration problem that stops a Run before it starts. The message says what to fix. */
export class ConfigError extends Data.TaggedError('ConfigError')<{ readonly message: string }> {}

export const isHttpUrl = Schema.makeFilter<string>(
  (value) =>
    (URL.canParse(value) && ['http:', 'https:'].includes(new URL(value).protocol)) ||
    'Expected an http or https URL',
);

// A name, so a key pasted in by mistake fails here and is never repeated in an error.
export const isEnvVarName = Schema.makeFilter<string>(
  (value) =>
    /^[A-Za-z_][A-Za-z0-9_]*$/.test(value) ||
    'Expected the name of an environment variable (letters, digits, and underscores), not a key',
);

/** Model access through an endpoint that serves the OpenAI Chat Completions API. */
export const OpenAICompatibleModel = Schema.Struct({
  provider: Schema.Literal('openai-compatible'),
  baseURL: Schema.String.check(isHttpUrl),
  model: Schema.NonEmptyString,
  apiKeyEnv: Schema.String.check(isEnvVarName),
});
export type OpenAICompatibleModel = typeof OpenAICompatibleModel.Type;

/** How an Agent reaches its model. `provider` discriminates the kinds. */
export const ModelSelection = OpenAICompatibleModel;
export type ModelSelection = typeof ModelSelection.Type;

const Provider = Schema.Struct({
  name: Schema.NonEmptyString,
  baseURL: OpenAICompatibleModel.fields.baseURL,
  apiKeyEnv: OpenAICompatibleModel.fields.apiKeyEnv,
});
const Providers = Schema.Array(Provider).check(
  Schema.makeFilter<ReadonlyArray<typeof Provider.Type>>((providers) => {
    const names = new Set(['Default']);
    for (const { name } of providers) {
      if (!name.trim() || name.trim() !== name || names.has(name)) {
        return 'Use distinct provider names without surrounding spaces. Default is reserved.';
      }
      names.add(name);
    }
    return true;
  }),
);
const phraseList = Schema.optionalKey(Schema.Array(Schema.String));
export const PhraseLists = Schema.Struct({
  thinking: phraseList,
  replying: phraseList,
  waiting: phraseList,
  'waiting.approval': phraseList,
  'waiting.question': phraseList,
  'waiting.secret': phraseList,
});

export const AgentConfig = Schema.Struct({
  name: Schema.NonEmptyString,
  instructions: Schema.NonEmptyString,
  model: ModelSelection,
  avatar: Schema.optionalKey(Schema.String),
  // Older files can still include a color. Only the browser theme supplies it now.
  color: Schema.optionalKey(Schema.String),
  phrases: Schema.optionalKey(PhraseLists),
  /** The names of the Connections the Agent may use (docs/configuration.md, "Connections"). */
  connections: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
});
export type AgentConfig = typeof AgentConfig.Type;

/** Where the Thread store keeps its data. */
export const StoreConfig = Schema.Struct({ file: Schema.optionalKey(Schema.NonEmptyString) });
export type StoreConfig = typeof StoreConfig.Type;

/** The Thread store file used when `store.file` is not set, relative to the working directory. */
export const defaultStoreFile = 'odin.db';

// ntfy's own rule for a topic name.
const isNtfyTopic = Schema.makeFilter<string>(
  (value) =>
    /^[-_A-Za-z0-9]{1,64}$/.test(value) ||
    'Expected an ntfy topic: 1 to 64 letters, digits, hyphens, and underscores',
);

// An ntfy server's address carries no secret: a user name, a password or
// ntfy's `?auth=` query would be written to the log with each failed send.
export const isPlainHttpUrl = Schema.makeFilter<string>((value) => {
  const url = URL.parse(value);
  return (
    (url !== null &&
      ['http:', 'https:'].includes(url.protocol) &&
      url.username === '' &&
      url.password === '' &&
      url.search === '' &&
      url.hash === '') ||
    'Expected an http or https URL with no user name, password, query or fragment. Put an access token in the variable that tokenEnv names'
  );
});

/** An ntfy server and topic, and the variable that holds its access token when it needs one. */
export const NtfyChannel = Schema.Struct({
  url: Schema.String.check(isPlainHttpUrl),
  topic: Schema.String.check(isNtfyTopic),
  tokenEnv: Schema.optionalKey(Schema.String.check(isEnvVarName)),
});
export type NtfyChannel = typeof NtfyChannel.Type;

/** Where Odin tells the owner that an Approval waits. See docs/configuration.md, "Notifications". */
export const NotificationConfig = Schema.Struct({ ntfy: NtfyChannel });
export type NotificationConfig = typeof NotificationConfig.Type;

const decodeNotification = Schema.decodeUnknownResult(
  Schema.Struct({ notification: NotificationConfig }),
  { onExcessProperty: 'error', errors: 'all' },
);

/** The notification section as the server reads it: a channel, a warning, or neither. */
export interface NotificationSection {
  readonly channel?: NtfyChannel;
  readonly warning?: string;
}

/**
 * The file's notification section, read: its ntfy channel, or, for a section
 * the server cannot read, a warning that names each field at fault and what to
 * fix, and no channel. A bad section never fails the file, because
 * notifications are not core: Odin then sends none. An absent section gives
 * neither.
 */
export function configuredNotification(
  config: Pick<OdinConfig, 'notification'>,
): NotificationSection {
  if (config.notification === undefined) {
    return {};
  }
  const read = decodeNotification({ notification: config.notification });
  return Result.isSuccess(read)
    ? { channel: read.success.notification.ntfy }
    : {
        warning: `The notification section cannot be read, so Odin sends no notifications until it is fixed:\n${read.failure.message}`,
      };
}

// The Judge (docs/configuration.md, "The Judge"): which configured provider
// and model reviews the calls the Policy marks review, and how long one
// review may take.

/** How long one Judge call may take when the file sets no timeout, in seconds. */
export const defaultJudgeTimeoutSeconds = 30;

const isPositive = Schema.makeFilter<number>(
  (value) => (Number.isFinite(value) && value > 0) || 'Expected a positive number of seconds',
);

export const ProviderModel = Schema.Struct({
  provider: Schema.NonEmptyString,
  model: Schema.NonEmptyString,
});

export const JudgeConfig = Schema.Struct({
  /** A configured provider's name (`Default` is the Agent's own endpoint) and a model id. With none, the Agent's own model. */
  model: Schema.optionalKey(ProviderModel),
  timeoutSeconds: Schema.optionalKey(Schema.Number.check(isPositive)),
});
export type JudgeConfig = typeof JudgeConfig.Type;

/** The providers a file configures: `Default`, from the Agent's model, and then each entry of `providers`. */
export function configuredProviders(
  config: Pick<OdinConfig, 'agent' | 'providers'>,
): ReadonlyArray<{ readonly name: string; readonly baseURL: string; readonly apiKeyEnv: string }> {
  const { baseURL, apiKeyEnv } = config.agent.model;
  return [{ name: 'Default', baseURL, apiKeyEnv }, ...(config.providers ?? [])];
}

/** What is wrong with the file's judge section beyond its shape: a selection that names no configured provider. */
function judgeProblem(config: OdinConfig): string | undefined {
  const named = config.judge?.model?.provider;
  const names = configuredProviders(config).map(({ name }) => name);
  return named === undefined || names.includes(named)
    ? undefined
    : `judge.model.provider names the provider ${JSON.stringify(named)}, which is not configured. Name one of: ${names.join(', ')}.`;
}

/** The whole configuration file. See docs/configuration.md. */
export const OdinConfig = Schema.Struct({
  agent: AgentConfig,
  store: Schema.optionalKey(StoreConfig),
  providers: Schema.optionalKey(Providers),
  /**
   * The Policy's first table, read by `setUpPolicy` only to set up a new
   * Thread store. A rule the server cannot read warns and never fails the
   * file (docs/configuration.md, "The Policy").
   */
  policy: Schema.optionalKey(Schema.Json),
  /**
   * Where Odin notifies the owner, read by `configuredNotification`. A section
   * the server cannot read warns and never fails the file
   * (docs/configuration.md, "Notifications").
   */
  notification: Schema.optionalKey(Schema.Json),
  /** The Judge's model and timeout. See docs/configuration.md, "The Judge". */
  judge: Schema.optionalKey(JudgeConfig),
  /** Invalid Compaction settings warn and use defaults in `configuredCompaction`. */
  compaction: Schema.optionalKey(Schema.Json),
  /** Shared memory is optional. A bad setting disables it without blocking chat. */
  memory: Schema.optionalKey(Schema.Json),
  /**
   * The external MCP servers Odin can reach, read by `grantedConnections`. A
   * Connection the server cannot read warns and never fails the file
   * (docs/configuration.md, "Connections").
   */
  connections: Schema.optionalKey(Schema.Json),
  /**
   * The tools Odin serves to MCP clients, read by `servedTools`. A section the
   * server cannot read warns and never fails the file (docs/configuration.md,
   * "Odin's MCP server").
   */
  mcp: Schema.optionalKey(Schema.Json),
});
export type OdinConfig = typeof OdinConfig.Type;

const decodeOdinConfig = Schema.decodeUnknownEffect(Schema.fromJsonString(OdinConfig), {
  onExcessProperty: 'error',
  errors: 'all',
});

/** The config file's absolute path: `ODIN_CONFIG` when set, else the default, against `cwd`. */
export function configPath({
  env,
  cwd,
}: {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
}): string {
  const configured = env['ODIN_CONFIG'];
  return resolve(
    cwd,
    configured === undefined || configured === '' ? defaultConfigFile : configured,
  );
}

/** The Thread store file's absolute path: `store.file` when set, else the default, against `cwd`. */
export function storeFilePath({
  config,
  cwd,
}: {
  readonly config: OdinConfig;
  readonly cwd: string;
}): string {
  return resolve(cwd, config.store?.file ?? defaultStoreFile);
}

/** Reads and validates the config file at `path`. */
export function loadOdinConfig(path: string): Effect.Effect<OdinConfig, ConfigError> {
  const invalid = (message: string) =>
    new ConfigError({ message: `The Odin config at ${path} is invalid:\n${message}` });
  return Effect.gen(function* () {
    const text = yield* Effect.tryPromise({
      try: () => readFile(path, 'utf8'),
      catch: (cause) =>
        new ConfigError({
          message: isMissingFile(cause)
            ? `No Odin config at ${path}. Copy apps/odin/odin.config.example.json there, or set ODIN_CONFIG to the config file's path.`
            : `Could not read the Odin config at ${path}: ${String(cause)}`,
        }),
    });
    const config = yield* decodeOdinConfig(text).pipe(
      Effect.mapError((error) => invalid(error.message)),
    );
    const problem = judgeProblem(config);
    return problem === undefined ? config : yield* Effect.fail(invalid(problem));
  });
}

/**
 * Loads the config file at `path` once. The first successful read is kept for
 * the life of the returned Effect, so a later bad edit never stops a running
 * Agent; a failed read is tried again the next time. Loads that overlap share
 * the read in progress, so only one read is ever kept.
 */
export function configLoader(path: string): Effect.Effect<OdinConfig, ConfigError> {
  // Built now, not on the first load: making it there can yield between the
  // check and the publication, and two loads would each make their own.
  // A failure has already expired when it is stored, whatever the clock says.
  return Effect.runSync(
    Effect.cachedWithTTL(loadOdinConfig(path), (exit) =>
      Exit.isSuccess(exit) ? Duration.infinity : Duration.negativeInfinity,
    ),
  );
}

function isMissingFile(cause: unknown): boolean {
  return cause instanceof Error && 'code' in cause && cause.code === 'ENOENT';
}
