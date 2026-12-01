import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveGitBin } from './exec';

const mocks = vi.hoisted(() => ({ execFileSync: vi.fn() }));
vi.mock('@gugu/core/local/childProcess', async (importOriginal) => ({
  ...await importOriginal<typeof import('@gugu/core/local/childProcess')>(),
  execFileSync: mocks.execFileSync,
}));


// gugu-dev#1963: without the developer tools, macOS's /usr/bin/git is an xcrun stub that fails and opens the system
// install prompt. Resolving Git never runs it; it stands for the developer directory's git.
describe('resolveGitBin on macOS', () => {
  const stub = '/usr/bin/git';
  const brew = '/opt/homebrew/bin/git';
  const clt = '/Library/Developer/CommandLineTools';
  let present: Set<string>;

  beforeEach(() => {
    present = new Set();
    vi.spyOn(fs, 'existsSync').mockImplementation((file) => present.has(String(file)));
    mocks.execFileSync.mockReset();
  });
  afterEach(() => vi.restoreAllMocks());

  const resolve = () => resolveGitBin({ PATH: '' }, () => null, undefined, 'darwin');
  const xcodeSelect = (dir: string | null) => mocks.execFileSync.mockImplementation((file: string, args: string[]) => {
    if (file !== 'xcode-select' || args[0] !== '-p') throw new Error(`unexpected ${file}`);
    if (!dir) throw new Error('xcode-select: error: unable to get active developer directory');
    return `${dir}\n`;
  });
  const ran = () => mocks.execFileSync.mock.calls.map(([file]) => file);

  it('no developer directory: the missing developer git, so a spawn fails as Git not installed', () => {
    present = new Set([stub]);
    xcodeSelect(null);
    expect(resolve()).toBe(`${clt}/usr/bin/git`);
    expect(ran()).toEqual(['xcode-select']);
  });

  it('a selected developer directory that no longer holds git is no git either', () => {
    present = new Set([stub]);
    xcodeSelect(clt);
    expect(resolve()).toBe(`${clt}/usr/bin/git`);
    expect(ran()).not.toContain(stub);
  });

  it('with the developer tools installed, the stub is git', () => {
    present = new Set([stub, `${clt}/usr/bin/git`]);
    xcodeSelect(clt);
    expect(resolve()).toBe(stub);
  });

  it('a real git elsewhere is used as before, without asking xcode-select', () => {
    present = new Set([brew, stub]);
    xcodeSelect(null);
    expect(resolve()).toBe(brew);
    expect(ran()).toEqual([]);
  });

  it('the same path off macOS is a real git', () => {
    present = new Set([stub]);
    expect(resolveGitBin({ PATH: '' }, () => null, undefined, 'linux')).toBe(stub);
    expect(ran()).toEqual([]);
  });
});
