import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adoptAccountAgents } from './adopt-account-agents';
import { managedMiseBinDir } from './managed-agent-home';
import { managedLauncher } from './mise-installer';

vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn() } }));
vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => '' } }));

let root: string;
const account = () => path.join(root, "account's home");
const computer = () => path.join(root, 'computer');
const old = (...rest: string[]) => path.join(account(), 'agents', ...rest);
const now = (...rest: string[]) => path.join(computer(), 'agents', ...rest);
const warn = vi.fn();

async function program(file: string, text: string) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
  await chmod(file, 0o755);
}

/** What an account's own install of one agent left, published by the real launcher writer. */
async function installed(binary: string, slug: string, node?: string) {
  const directory = old('mise', 'data', 'installs', slug, '1.2.3');
  await program(path.join(directory, 'bin', binary), '#!/bin/sh\necho ' + (node ? '"$(command -v node)"' : '1.2.3') + '\n');
  const nodeBin = node ? old('mise', 'data', 'installs', 'node', node, 'bin') : undefined;
  if (nodeBin) await program(path.join(nodeBin, 'node'), '#!/bin/sh\n');
  await program(old('mise', 'operations', binary, 'global.toml'), '[tools]\n');
  await program(old('mise-bin', binary), managedLauncher(path.join(directory, 'bin', binary), nodeBin, '1.2.3', [], directory));
}

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'adopt-agents-'));
  vi.stubEnv('GUGU_HOME', account());
  vi.stubEnv('GUGU_TOOLS_HOME', computer());
  warn.mockClear();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

describe.skipIf(process.platform === 'win32')('adoptAccountAgents', () => {
  it("moves an account's agent into the computer's folder, where its launcher runs", async () => {
    await installed('codex', 'http-gugu-codex');
    expect(managedMiseBinDir()).toBe(now('mise-bin'));

    expect(await adoptAccountAgents(account(), warn)).toEqual(['codex']);

    expect(execFileSync(now('mise-bin', 'codex'), { encoding: 'utf8' })).toBe('1.2.3\n');
    expect(await readFile(now('mise-bin', 'codex'), 'utf8')).not.toContain('account');
    await expect(stat(now('mise', 'operations', 'codex', 'global.toml'))).resolves.toBeTruthy();
    await expect(stat(old('mise', 'data', 'installs', 'http-gugu-codex'))).rejects.toThrow();
    await expect(stat(old('mise-bin', 'codex'))).rejects.toThrow();
    expect(warn).not.toHaveBeenCalled();
  });

  it('runs a launcher that spells the account folder another way than it is named now', async () => {
    await installed('pi', 'npm-pi', '24.21.0');
    // The same folder reached through a link: the install was published under one name, the account is opened under another.
    const linked = path.join(root, 'linked home');
    await symlink(account(), linked);

    expect(await adoptAccountAgents(linked, warn)).toEqual(['pi']);

    expect(execFileSync(now('mise-bin', 'pi'), { encoding: 'utf8' })).toBe(now('mise', 'data', 'installs', 'node', '24.21.0', 'bin', 'node') + '\n');
    expect(await readFile(now('mise-bin', 'pi'), 'utf8')).not.toContain('account');
  });

  it("copies the node an npm agent runs on, leaving the account's for its connectors", async () => {
    await installed('pi', 'npm-pi', '24.21.0');

    expect(await adoptAccountAgents(account(), warn)).toEqual(['pi']);

    expect(execFileSync(now('mise-bin', 'pi'), { encoding: 'utf8' })).toBe(now('mise', 'data', 'installs', 'node', '24.21.0', 'bin', 'node') + '\n');
    await expect(stat(old('mise', 'data', 'installs', 'node', '24.21.0', 'bin', 'node'))).resolves.toBeTruthy();
  });

  it('leaves an agent the computer already has', async () => {
    await installed('codex', 'http-gugu-codex');
    await program(now('mise-bin', 'codex'), 'the computer’s own');

    expect(await adoptAccountAgents(account(), warn)).toEqual([]);

    expect(await readFile(now('mise-bin', 'codex'), 'utf8')).toBe('the computer’s own');
    await expect(stat(old('mise', 'data', 'installs', 'http-gugu-codex'))).resolves.toBeTruthy();
  });

  it('says what it could not move and goes on with the rest', async () => {
    await installed('claude', 'http-gugu-claude');
    await installed('codex', 'http-gugu-codex');
    await rm(old('mise', 'operations', 'claude'), { recursive: true });

    expect(await adoptAccountAgents(account(), warn)).toEqual(['codex']);

    expect(warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ agent: 'claude' }));
    await expect(stat(old('mise-bin', 'claude'))).resolves.toBeTruthy();
  });

  it('does nothing for an account that never installed one', async () => {
    expect(await adoptAccountAgents(account(), warn)).toEqual([]);
    await expect(stat(computer())).rejects.toThrow();
  });
});
