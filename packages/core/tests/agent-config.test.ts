import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Effect, Exit, Scheduler } from 'effect';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import {
  configLoader,
  configPath,
  configuredNotification,
  loadOdinConfig,
  storeFilePath,
  textAdapterFor,
} from '../src/index.ts';
import type { OdinConfig } from '../src/index.ts';
import { readPolicy } from '../src/policy.ts';

// Spies on the file reads while keeping the real file system behind them.
vi.mock(import('node:fs/promises'), { spy: true });

const validConfig = {
  agent: {
    name: 'Odin',
    instructions: 'You are Odin.',
    model: {
      provider: 'openai-compatible',
      baseURL: 'https://models.example/v1',
      model: 'test-model',
      apiKeyEnv: 'TEST_MODEL_KEY',
    },
  },
} satisfies OdinConfig;

const directories: Array<string> = [];

afterEach(async () => {
  vi.mocked(readFile).mockClear();
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

async function writeConfig(contents: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'odin-config-'));
  directories.push(directory);
  const path = join(directory, 'odin.config.json');
  await writeFile(path, contents);
  return path;
}

async function failureMessage<A>(effect: Effect.Effect<A, { readonly message: string }>) {
  const exit = await Effect.runPromiseExit(effect);
  if (Exit.isSuccess(exit)) {
    throw new Error('Expected the effect to fail');
  }
  const error = exit.cause.reasons.find((reason) => reason._tag === 'Fail')?.error;
  return error?.message ?? '';
}

test('a valid config file loads its Agent', async () => {
  const path = await writeConfig(JSON.stringify(validConfig));

  const config = await Effect.runPromise(loadOdinConfig(path));

  expect(config).toEqual(validConfig);
});

test('a missing config file names the path and how to fix it', async () => {
  const path = join(tmpdir(), 'odin-config-does-not-exist', 'odin.config.json');

  const message = await failureMessage(loadOdinConfig(path));

  expect(message).toContain(path);
  expect(message).toContain('ODIN_CONFIG');
  expect(message).toContain('odin.config.example.json');
});

test('an invalid field names the path and the field at fault', async () => {
  const path = await writeConfig(
    JSON.stringify({ agent: { ...validConfig.agent, instructions: '', extra: true } }),
  );

  const message = await failureMessage(loadOdinConfig(path));

  expect(message).toContain(path);
  expect(message).toContain('instructions');
  expect(message).toContain('extra');
});

test('a config file loads the Agent avatar and color as written', async () => {
  const agent = { ...validConfig.agent, avatar: 'ravens.svg', color: '#0B6E4F' };
  const path = await writeConfig(JSON.stringify({ agent }));

  const config = await Effect.runPromise(loadOdinConfig(path));

  expect(config.agent).toEqual(agent);
});

test('an avatar or a color that is not text names the field at fault', async () => {
  const path = await writeConfig(
    JSON.stringify({ agent: { ...validConfig.agent, avatar: 42, color: ['#000000'] } }),
  );

  const message = await failureMessage(loadOdinConfig(path));

  expect(message).toContain('avatar');
  expect(message).toContain('color');
});

test('a file that is not JSON fails with the path', async () => {
  const path = await writeConfig('{ not json');

  const message = await failureMessage(loadOdinConfig(path));

  expect(message).toContain(`The Odin config at ${path} is invalid`);
});

test('a missing key variable names the variable', async () => {
  const message = await failureMessage(
    textAdapterFor({ model: validConfig.agent.model, env: { TEST_MODEL_KEY: '' } }),
  );

  expect(message).toContain('TEST_MODEL_KEY');
  expect(message).toContain('not set or is empty');
});

test('a key written into apiKeyEnv is rejected without repeating it', async () => {
  const key = 'sk-live-0123456789abcdef';
  const path = await writeConfig(
    JSON.stringify({
      agent: { ...validConfig.agent, model: { ...validConfig.agent.model, apiKeyEnv: key } },
    }),
  );

  const message = await failureMessage(loadOdinConfig(path));

  expect(message).toContain('apiKeyEnv');
  expect(message).not.toContain(key);
});

test('a baseURL without an http or https scheme names the field', async () => {
  const path = await writeConfig(
    JSON.stringify({
      agent: {
        ...validConfig.agent,
        model: { ...validConfig.agent.model, baseURL: 'gateway.example:8317/v1' },
      },
    }),
  );

  const message = await failureMessage(loadOdinConfig(path));

  expect(message).toContain('baseURL');
});

test('ODIN_CONFIG picks the config file, against the working directory', () => {
  expect(configPath({ env: { ODIN_CONFIG: 'conf/odin.json' }, cwd: '/srv/odin' })).toBe(
    '/srv/odin/conf/odin.json',
  );
  expect(configPath({ env: {}, cwd: '/srv/odin' })).toBe('/srv/odin/odin.config.json');
});

test('store.file names the Thread store file, against the working directory', () => {
  expect(
    storeFilePath({
      config: { ...validConfig, store: { file: 'data/odin.db' } },
      cwd: '/srv/odin',
    }),
  ).toBe('/srv/odin/data/odin.db');
  expect(storeFilePath({ config: validConfig, cwd: '/srv/odin' })).toBe('/srv/odin/odin.db');
  expect(storeFilePath({ config: { ...validConfig, store: {} }, cwd: '/srv/odin' })).toBe(
    '/srv/odin/odin.db',
  );
});

test('a store section without a file loads, keeping the default', async () => {
  const path = await writeConfig(JSON.stringify({ ...validConfig, store: {} }));

  const config = await Effect.runPromise(loadOdinConfig(path));

  expect(config.store).toEqual({});
});

test('a bad Compaction section leaves the rest of the file available', async () => {
  const path = await writeConfig(JSON.stringify({ ...validConfig, compaction: 'invalid' }));

  const config = await Effect.runPromise(loadOdinConfig(path));

  expect(config.agent).toEqual(validConfig.agent);
});

test('a policy section loads, and the Policy reads its rules', async () => {
  const policy = { rules: [{ principal: 'owner', toolClass: 'consequential', outcome: 'allow' }] };
  const path = await writeConfig(JSON.stringify({ ...validConfig, policy }));

  const config = await Effect.runPromise(loadOdinConfig(path));

  expect(readPolicy(config.policy).rules).toEqual([
    {
      rule: 1,
      principal: { match: 'kind', kind: 'owner' },
      tool: { match: 'class', toolClass: 'consequential' },
      workspace: null,
      outcome: 'allow',
    },
  ]);
});

test('a policy rule the server cannot read does not fail the config', async () => {
  const policy = { rules: [{ toolClass: 'destructive', outcome: 'deny' }] };
  const path = await writeConfig(JSON.stringify({ ...validConfig, policy }));

  const config = await Effect.runPromise(loadOdinConfig(path));

  expect(readPolicy(config.policy).unreadable.map(({ rule }) => rule)).toEqual([1]);
});

test('a config with no policy section takes the default rows alone', async () => {
  const path = await writeConfig(JSON.stringify(validConfig));

  const config = await Effect.runPromise(loadOdinConfig(path));

  expect(readPolicy(config.policy)).toMatchObject({ rules: [], unreadable: [] });
  expect(readPolicy(config.policy).defaults).toHaveLength(8);
});

test('an empty store.file names the field at fault', async () => {
  const path = await writeConfig(JSON.stringify({ ...validConfig, store: { file: '' } }));

  const message = await failureMessage(loadOdinConfig(path));

  expect(message).toContain('file');
});

test('the config loader keeps its first good read when the file later breaks', async () => {
  const path = await writeConfig(JSON.stringify(validConfig));
  const loadConfig = configLoader(path);

  const first = await Effect.runPromise(loadConfig);
  await writeFile(path, '{ broken');
  const second = await Effect.runPromise(loadConfig);

  expect(second).toEqual(first);
});

test('the config loader reads again after a failed read', async () => {
  const path = await writeConfig('{ broken');
  const loadConfig = configLoader(path);

  expect(await failureMessage(loadConfig)).toContain('is invalid');
  await writeFile(path, JSON.stringify(validConfig));

  expect(await Effect.runPromise(loadConfig)).toEqual(validConfig);
});

const defaultScheduler = new Scheduler.MixedScheduler();
const yieldingScheduler: Scheduler.Scheduler = {
  executionMode: 'async',
  shouldYield: () => true,
  makeDispatcher: () => defaultScheduler.makeDispatcher(),
};
const schedulers = [
  { name: 'the default scheduler', scheduler: defaultScheduler },
  { name: 'a scheduler that yields after every operation', scheduler: yieldingScheduler },
];

/** Runs two loads that overlap, under `scheduler`, and gives each one's Exit. */
function overlappingLoads(
  loadConfig: ReturnType<typeof configLoader>,
  scheduler: Scheduler.Scheduler,
) {
  return Effect.runPromise(
    Effect.all([Effect.exit(loadConfig), Effect.exit(loadConfig)], {
      concurrency: 'unbounded',
    }).pipe(Effect.provideService(Scheduler.Scheduler, scheduler)),
  );
}

test.each(schedulers)(
  'overlapping first loads share one read under $name, and that read is the one kept',
  async ({ scheduler }) => {
    const path = await writeConfig(JSON.stringify(validConfig));
    const loadConfig = configLoader(path);

    const [first, second] = await overlappingLoads(loadConfig, scheduler);
    await writeFile(path, '{ broken');
    const later = await Effect.runPromise(loadConfig);

    expect(readFile).toHaveBeenCalledTimes(1);
    expect(Exit.isSuccess(first) && Exit.isSuccess(second)).toBe(true);
    if (Exit.isSuccess(first) && Exit.isSuccess(second)) {
      expect(second.value).toBe(first.value);
      expect(later).toBe(first.value);
    }
  },
);

test.each(schedulers)(
  'overlapping loads all see one failed read under $name, and the next load reads again',
  async ({ scheduler }) => {
    const path = await writeConfig('{ broken');
    const loadConfig = configLoader(path);

    const [first, second] = await overlappingLoads(loadConfig, scheduler);

    expect(readFile).toHaveBeenCalledTimes(1);
    expect(Exit.isFailure(first)).toBe(true);
    expect(second).toEqual(first);

    await writeFile(path, JSON.stringify(validConfig));
    const retried = await Effect.runPromise(loadConfig);

    expect(retried).toEqual(validConfig);
    expect(await Effect.runPromise(loadConfig)).toBe(retried);
    expect(readFile).toHaveBeenCalledTimes(2);
  },
);

test('a server can offer a named provider and seed waiting phrases', async () => {
  const gateway = {
    name: 'Fleet gateway',
    baseURL: 'https://gateway.example/v1',
    apiKeyEnv: 'GATEWAY_KEY',
  };
  const config = {
    agent: { ...validConfig.agent, phrases: { 'waiting.question': ['Your thoughts?'] } },
    providers: [gateway],
  };
  const path = await writeConfig(JSON.stringify(config));
  expect(await Effect.runPromise(loadOdinConfig(path))).toEqual(config);
  for (const providers of [
    [gateway, gateway],
    [{ ...gateway, name: 'Default' }],
    [{ ...gateway, name: '    ' }],
  ]) {
    await writeFile(path, JSON.stringify({ ...config, providers }));
    expect(await failureMessage(loadOdinConfig(path))).toContain('providers');
  }
});

// The Judge's section (docs/configuration.md, "The Judge").

const gateway = {
  name: 'Fleet gateway',
  baseURL: 'https://gateway.example/v1',
  apiKeyEnv: 'GW_KEY',
};

test('a judge section loads with a provider and model selection and a timeout', async () => {
  const judge = {
    model: { provider: 'Fleet gateway', model: 'small-model' },
    timeoutSeconds: 20,
  };
  const path = await writeConfig(JSON.stringify({ ...validConfig, providers: [gateway], judge }));

  const config = await Effect.runPromise(loadOdinConfig(path));

  expect(config.judge).toEqual(judge);
});

test("a judge selection may name the Default provider, which is the Agent's own endpoint", async () => {
  const judge = { model: { provider: 'Default', model: 'small-model' } };
  const path = await writeConfig(JSON.stringify({ ...validConfig, judge }));

  expect((await Effect.runPromise(loadOdinConfig(path))).judge).toEqual(judge);
});

test('a judge selection that names an unknown provider is a configuration error that names it', async () => {
  const path = await writeConfig(
    JSON.stringify({
      ...validConfig,
      providers: [gateway],
      judge: { model: { provider: 'Nowhere', model: 'small-model' } },
    }),
  );

  const message = await failureMessage(loadOdinConfig(path));

  expect(message).toContain(path);
  expect(message).toContain('judge.model.provider');
  expect(message).toContain('Nowhere');
  expect(message).toContain('Default, Fleet gateway');
});

test('a judge timeout that is not a positive number of seconds, or a field the section does not take, names the field', async () => {
  for (const judge of [{ timeoutSeconds: 0 }, { timeoutSeconds: 'soon' }, { prompt: 'Be kind.' }]) {
    const path = await writeConfig(JSON.stringify({ ...validConfig, judge }));

    const message = await failureMessage(loadOdinConfig(path));

    expect(message).toContain(path);
    expect(message).toContain(Object.keys(judge)[0]);
  }
});

test('a notification section loads an ntfy channel with the name of its token variable', async () => {
  const notification = {
    ntfy: { url: 'https://ntfy.example', topic: 'odin-approvals', tokenEnv: 'ODIN_NTFY_TOKEN' },
  };
  const path = await writeConfig(JSON.stringify({ ...validConfig, notification }));

  expect((await Effect.runPromise(loadOdinConfig(path))).notification).toEqual(notification);
});

test('a notification section the server cannot read still loads the file, and warns of each field at fault and sends nothing', async () => {
  const path = await writeConfig(
    JSON.stringify({
      ...validConfig,
      notification: {
        ntfy: { url: 'ntfy.example', topic: 'odin approvals', tokenEnv: 'tk_s3cr3t-value' },
      },
    }),
  );

  const config = await Effect.runPromise(loadOdinConfig(path));
  const { channel, warning } = configuredNotification(config);

  expect(config.agent.name).toBe(validConfig.agent.name);
  expect(channel).toBeUndefined();
  expect(warning).toContain('Odin sends no notifications');
  expect(warning).toContain('["notification"]["ntfy"]["url"]');
  expect(warning).toContain('["notification"]["ntfy"]["topic"]');
  expect(warning).toContain('["notification"]["ntfy"]["tokenEnv"]');
  expect(warning).not.toContain('tk_s3cr3t-value');
});

test('an ntfy URL with a user name, a password, a query or a fragment is refused, and the warning repeats none of them', () => {
  for (const url of [
    'https://odin:s3cret-pass@ntfy.example',
    'https://ntfy.example/?auth=s3cret-query',
    'https://ntfy.example/#s3cret-fragment',
  ]) {
    const { channel, warning } = configuredNotification({
      notification: { ntfy: { url, topic: 'odin-approvals' } },
    });

    expect(channel).toBeUndefined();
    expect(warning).toContain('["notification"]["ntfy"]["url"]');
    expect(warning).toContain('tokenEnv');
    expect(warning).not.toMatch(/s3cret/);
  }
});

test('a readable notification section gives its channel and no warning, and an absent one gives neither', () => {
  const ntfy = {
    url: 'https://ntfy.example',
    topic: 'odin-approvals',
    tokenEnv: 'ODIN_NTFY_TOKEN',
  };

  expect(configuredNotification({ notification: { ntfy } })).toEqual({ channel: ntfy });
  expect(configuredNotification({})).toEqual({});
});
