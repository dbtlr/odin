import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Effect } from 'effect';
import { afterEach, expect, test } from 'vite-plus/test';
import { contrastRatio, defaultAgentColor, resolveAgentIdentity } from '../src/index.ts';
import type { AgentConfig } from '../src/index.ts';

const agent = {
  name: 'Odin',
  instructions: 'You are Odin.',
  model: {
    provider: 'openai-compatible',
    baseURL: 'https://models.example/v1',
    model: 'test-model',
    apiKeyEnv: 'TEST_MODEL_KEY',
  },
} satisfies AgentConfig;

const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><circle r="24"/></svg>';

const directories: Array<string> = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

async function workingDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'odin-identity-'));
  directories.push(directory);
  return directory;
}

function resolve(overrides: Partial<AgentConfig>, cwd: string) {
  return Effect.runPromise(resolveAgentIdentity({ agent: { ...agent, ...overrides }, cwd }));
}

test('an Agent with no avatar or color shows its initial on the default color', async () => {
  const { identity, warnings } = await resolve({}, await workingDirectory());

  expect(identity).toEqual({
    name: 'Odin',
    initial: 'O',
    color: defaultAgentColor,
    avatar: undefined,
  });
  expect(warnings).toEqual([]);
});

test('the initial is the first letter of the name, capitalized, past leading spaces', async () => {
  const { identity } = await resolve({ name: '  émile' }, await workingDirectory());

  expect(identity.initial).toBe('É');
});

test('an avatar file resolves against the working directory and is read with its content type', async () => {
  const cwd = await workingDirectory();
  await mkdir(join(cwd, 'art'));
  await writeFile(join(cwd, 'art', 'ravens.svg'), svg);

  const { identity, warnings } = await resolve({ avatar: 'art/ravens.svg' }, cwd);

  expect(identity.avatar).toEqual({
    kind: 'file',
    contentType: 'image/svg+xml',
    bytes: new Uint8Array(Buffer.from(svg)),
  });
  expect(warnings).toEqual([]);
});

test.each([
  ['face.png', 'image/png'],
  ['face.webp', 'image/webp'],
  ['face.jpg', 'image/jpeg'],
  ['face.jpeg', 'image/jpeg'],
])('an avatar file named %s is served as %s', async (file, contentType) => {
  const cwd = await workingDirectory();
  await writeFile(join(cwd, file), 'image bytes');

  const { identity } = await resolve({ avatar: file }, cwd);

  expect(identity.avatar).toMatchObject({ kind: 'file', contentType });
});

test('an avatar file extension matches in any letter case', async () => {
  const cwd = await workingDirectory();
  await writeFile(join(cwd, 'IMG_001.JPG'), 'image bytes');

  const { identity, warnings } = await resolve({ avatar: 'IMG_001.JPG' }, cwd);

  expect(identity.avatar).toMatchObject({ kind: 'file', contentType: 'image/jpeg' });
  expect(warnings).toEqual([]);
});

test('an avatar that starts with http:// or https:// but is not a URL warns and falls back', async () => {
  const { identity, warnings } = await resolve({ avatar: 'https://' }, await workingDirectory());

  expect(identity.avatar).toBeUndefined();
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain('agent.avatar');
});

test.each([
  'https://images.example/odin.png',
  'http://tailnet-host:8080/odin.svg',
  'HTTPS://images.example/odin.png',
])('an avatar URL %s goes to the browser as it is', async (url) => {
  const { identity, warnings } = await resolve({ avatar: url }, await workingDirectory());

  expect(identity.avatar).toEqual({ kind: 'url', url });
  expect(warnings).toEqual([]);
});

test('a missing avatar file warns with the field and the path, and falls back to the initial', async () => {
  const cwd = await workingDirectory();

  const { identity, warnings } = await resolve({ avatar: 'missing.svg' }, cwd);

  expect(identity.avatar).toBeUndefined();
  expect(identity.initial).toBe('O');
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain('agent.avatar');
  expect(warnings[0]).toContain(join(cwd, 'missing.svg'));
});

test('an avatar file with an unsupported extension warns and falls back to the initial', async () => {
  const cwd = await workingDirectory();
  await writeFile(join(cwd, 'odin.gif'), 'image bytes');

  const { identity, warnings } = await resolve({ avatar: 'odin.gif' }, cwd);

  expect(identity.avatar).toBeUndefined();
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain('agent.avatar');
  expect(warnings[0]).toContain('.svg');
});

test('an avatar path that is a directory warns and falls back to the initial', async () => {
  const cwd = await workingDirectory();
  await mkdir(join(cwd, 'odin.svg'));

  const { identity, warnings } = await resolve({ avatar: 'odin.svg' }, cwd);

  expect(identity.avatar).toBeUndefined();
  expect(warnings[0]).toContain('agent.avatar');
});

test.each(['#0B6E4F', '#333'])('a readable color %s becomes the Agent color', async (color) => {
  const { identity, warnings } = await resolve({ color }, await workingDirectory());

  expect(identity.color).toBe(color);
  expect(warnings).toEqual([]);
});

test.each(['blue', '3B32C4', '#3B32C', '#3B32C4FF', ''])(
  'a malformed color %j warns with the field and falls back to the default',
  async (color) => {
    const { identity, warnings } = await resolve({ color }, await workingDirectory());

    expect(identity.color).toBe(defaultAgentColor);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('agent.color');
  },
);

test('a color too light to read on the column warns with the contrast and falls back', async () => {
  const { identity, warnings } = await resolve({ color: '#88CCFF' }, await workingDirectory());

  expect(identity.color).toBe(defaultAgentColor);
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain('agent.color');
  expect(warnings[0]).toContain('3:1');
});

test('a color that passes on the column but not under white text still falls back', async () => {
  // #888888 reads on the column at about 3.4:1, but white text on it is about 3.5:1.
  expect(contrastRatio('#888888', '#FDFAF9')).toBeGreaterThanOrEqual(3);
  expect(contrastRatio('#FFFFFF', '#888888')).toBeLessThan(4.5);

  const { identity, warnings } = await resolve({ color: '#888888' }, await workingDirectory());

  expect(identity.color).toBe(defaultAgentColor);
  expect(warnings[0]).toContain('4.5:1');
});

test('a bad avatar and a bad color each warn', async () => {
  const { warnings } = await resolve(
    { avatar: 'missing.png', color: 'teal' },
    await workingDirectory(),
  );

  expect(warnings).toHaveLength(2);
});

test('the default color meets both contrast floors', () => {
  expect(contrastRatio(defaultAgentColor, '#FDFAF9')).toBeGreaterThanOrEqual(3);
  expect(contrastRatio('#FFFFFF', defaultAgentColor)).toBeGreaterThanOrEqual(4.5);
});

test('contrast is the WCAG ratio, the same in either order', () => {
  expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 5);
  expect(contrastRatio('#FFFFFF', '#000000')).toBeCloseTo(21, 5);
  expect(contrastRatio('#777', '#777777')).toBeCloseTo(1, 5);
});
