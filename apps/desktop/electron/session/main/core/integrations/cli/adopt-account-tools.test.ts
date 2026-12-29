import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { adoptAccountCliTools, publishCliLauncher } from './cli-integrations';
import { installedCliTool, isCliToolInstalled } from './cli-tool-installer';
import { cliBinaryName, cliToolRecipe } from './cli-tools';

const recipe = cliToolRecipe('wecom-cli');
const bin = cliBinaryName(recipe.bin);
const launcher = process.platform === 'win32' ? `${recipe.bin}.cmd` : recipe.bin;
let root: string;
const account = () => path.join(root, 'account');
const computer = () => path.join(root, 'computer');
const old = () => path.join(account(), 'integration-tools', 'wecom-cli', recipe.version);
const moved = () => path.join(computer(), 'connector-tools', 'wecom-cli', recipe.version);

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'gugu-adopt-tools-'));
  vi.stubEnv('GUGU_HOME', account());
  vi.stubEnv('GUGU_TOOLS_HOME', computer());
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

async function install(dir: string, program: string, complete = true) {
  await mkdir(path.join(dir, 'bin'), { recursive: true });
  await mkdir(path.join(dir, 'skills'), { recursive: true });
  await writeFile(path.join(dir, 'bin', bin), program);
  if (complete) await writeFile(path.join(dir, '.complete'), `${recipe.version}\n`);
}
const warn = () => { throw new Error('adoption warned'); };

it('moves the account’s program to the computer and points its launcher there, keeping the sign-in', async () => {
  await install(old(), 'program');
  const home = installedCliTool('wecom-cli').homeDir;
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'sign-in'), 'kept');
  await publishCliLauncher(recipe, { ...installedCliTool('wecom-cli'), binPath: path.join(old(), 'bin', bin) });

  await adoptAccountCliTools(warn);

  expect(existsSync(old())).toBe(false);
  expect(await readFile(path.join(moved(), 'bin', bin), 'utf8')).toBe('program');
  expect(isCliToolInstalled('wecom-cli')).toBe(true);
  const script = await readFile(path.join(account(), 'integration-tools', 'bin', launcher), 'utf8');
  expect(script).toContain(path.join(moved(), 'bin', bin));
  expect(script).not.toContain(old());
  expect(await readFile(path.join(home, 'sign-in'), 'utf8')).toBe('kept');
});

it('keeps the copy the computer already has and replaces an incomplete one', async () => {
  await install(old(), 'second account');
  await install(moved(), 'first account');
  await adoptAccountCliTools(warn);
  expect(await readFile(path.join(moved(), 'bin', bin), 'utf8')).toBe('first account');
  expect(existsSync(old())).toBe(false);

  await rm(moved(), { recursive: true });
  await install(moved(), 'half', false);
  await install(old(), 'whole');
  await adoptAccountCliTools(warn);
  expect(await readFile(path.join(moved(), 'bin', bin), 'utf8')).toBe('whole');
});
