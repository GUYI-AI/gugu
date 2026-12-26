import { lstat, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { removeCliCredentials } from './cli-credentials';
import { publishCliLauncher } from './cli-integrations';
import { cliToolEnv } from './cli-login';
import { installedCliTool } from './cli-tool-installer';
import { cliToolRecipe } from './cli-tools';

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;

// The links are POSIX links on a pretended macOS; a Windows runner cannot make them without privileges.
describe.skipIf(platform.value === 'win32')('a tool that runs with its own HOME', () => {
  let root: string;
  let keychains: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'gugu-cli-home-'));
    keychains = path.join(root, 'person', 'Library', 'Keychains');
    await mkdir(keychains, { recursive: true });
    await writeFile(path.join(keychains, 'login.keychain-db'), 'theirs');
    vi.stubEnv('HOME', path.join(root, 'person'));
    vi.stubEnv('GUGU_HOME', path.join(root, 'gugu'));
    vi.stubEnv('GUGU_CLOUD_COMPUTER', '0');
    Object.defineProperty(process, 'platform', { value: 'darwin' });
  });
  afterEach(async () => {
    Object.defineProperty(process, 'platform', platform);
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });
  const linkIn = (home: string) => path.join(home, 'Library', 'Keychains');

  it.each(['lark-cli', 'tmeet', 'dws'] as const)('finds the login keychain from the %s home, from our calls and from the agent launcher', async (tool) => {
    const installed = installedCliTool(tool);
    cliToolEnv(cliToolRecipe(tool), installed);
    expect(await readlink(linkIn(installed.homeDir))).toBe(keychains);
    await rm(installed.homeDir, { recursive: true });
    await publishCliLauncher(cliToolRecipe(tool), installed);
    expect(await readlink(linkIn(installed.homeDir))).toBe(keychains);
  });

  it('disconnecting removes the link and leaves the keychains', async () => {
    const installed = installedCliTool('lark-cli');
    cliToolEnv(cliToolRecipe('lark-cli'), installed);
    await removeCliCredentials('lark-cli');
    await expect(lstat(installed.homeDir)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(path.join(keychains, 'login.keychain-db'), 'utf8')).toBe('theirs');
  });

  it('keeps a keychain folder already saved in the tool home, and points an outdated link again', async () => {
    const own = installedCliTool('lark-cli');
    await mkdir(linkIn(own.homeDir), { recursive: true });
    cliToolEnv(cliToolRecipe('lark-cli'), own);
    expect((await lstat(linkIn(own.homeDir))).isDirectory()).toBe(true);

    const moved = installedCliTool('tmeet');
    await mkdir(path.dirname(linkIn(moved.homeDir)), { recursive: true });
    await symlink('/Users/someone-else/Library/Keychains', linkIn(moved.homeDir));
    cliToolEnv(cliToolRecipe('tmeet'), moved);
    expect(await readlink(linkIn(moved.homeDir))).toBe(keychains);
  });

  it('leaves a tool that keeps the real HOME alone', async () => {
    const installed = installedCliTool('wecom-cli');
    cliToolEnv(cliToolRecipe('wecom-cli'), installed);
    await expect(lstat(installed.homeDir)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
