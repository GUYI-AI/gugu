import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const home = mkdtempSync(path.join(tmpdir(), 'connector-runtime-'));
// The person's own `~/.npmrc` changes what the launcher adds, so this one has an empty home.
vi.stubEnv('HOME', home);
afterAll(() => rmSync(home, { recursive: true, force: true }));

const exec = vi.fn();
vi.mock('../../../../foundation/run-program', () => ({ runProgram: (...args: unknown[]) => exec(...args) }));
const mise = vi.fn();
vi.mock('../../../../foundation/mise-process', async (original) => ({ ...await original<object>(), runMiseProcess: (...args: unknown[]) => mise(...args) }));
const sample = vi.fn();
vi.mock('../dependencies/install-source-race', () => ({ sampleInstallArchive: (...args: unknown[]) => sample(...args) }));
vi.mock('../dependencies/install-source-transport', () => ({ createInstallTransport: () => ({ fetch: vi.fn() }) }));
vi.mock('../dependencies/mise-installer', () => ({ bundledMisePath: () => '/app/mise', miseEnvironment: () => ({}) }));
vi.mock('../dependencies/managed-agent-home', () => ({ managedAgentPrefix: () => path.join(home, 'agents') }));
vi.mock('../dependencies/managed-launcher-publication', () => ({
  replaceManagedLauncher: async (from: string, to: string) => (await import('node:fs/promises')).rename(from, to),
}));
vi.mock('../../../../foundation/egress/installer', () => ({ installerEnvironment: async (_url: string, env: object) => env }));
vi.mock('@main/core/mcp/owned-stdio-transport', () => ({
  ownedStdioEnv: () => ({ PATH: '/usr/bin:/bin' }),
  lastStderrLine: (text: string) => text.trim().split('\n').at(-1) ?? '',
}));
vi.mock('@main/core/pty/pty-env', () => ({ buildAgentEnv: () => ({}) }));
vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn() } }));

const { connectorLauncher, hasOwnRuntime, installRuntime } = await import('./runtime');
const { errorLine } = await import('./check');
const posix = process.platform !== 'win32';

/** What a mise download leaves behind: a folder with the program in it. */
function downloaded() {
  const directory = mkdtempSync(path.join(home, 'download-'));
  const bin = path.join(directory, 'bin');
  execFileSync('mkdir', ['-p', bin]);
  writeFileSync(path.join(bin, 'npx'), '#!/bin/sh\necho "$npm_config_registry $*"\n');
  chmodSync(path.join(bin, 'npx'), 0o755);
  return directory;
}

beforeEach(() => {
  exec.mockReset().mockResolvedValue({ stdout: '' });
  mise.mockReset();
  sample.mockReset();
});

describe('the person’s own programs', () => {
  const versions = (node: string | null) => exec.mockImplementation(async (command: string) => {
    if (node === null) throw new Error('ENOENT');
    return { stdout: command === 'node' ? node : '11.0.0' };
  });

  it('are used when they work and are not too old', async () => {
    versions('v22.1.0');
    expect(await hasOwnRuntime('node')).toBe(true);
    versions('v16.20.0');
    expect(await hasOwnRuntime('node')).toBe(false);
    versions(null);
    expect(await hasOwnRuntime('node')).toBe(false);
    expect(await hasOwnRuntime('uv')).toBe(false);
  });
});

describe.runIf(posix)('installing Node', () => {
  const registry = (launcher: string) => execFileSync(launcher, ['-y', 'a b'], { env: {} }).toString().trim();
  const faster = (winner: string) => sample.mockImplementation(async (url: string) =>
    ({ bytesPerSecond: url.includes(winner) ? 100 : 1 }));
  const mirrorOf = (call: unknown[]) => (call[2] as { env: Record<string, string> }).env.MISE_NODE_MIRROR_URL;

  it('takes the faster source and writes a launcher that adds nothing for the official one', async () => {
    faster('nodejs.org');
    const directory = downloaded();
    mise.mockImplementation(async (_bin: string, args: string[]) => (args[0] === 'where' ? directory : ''));
    const launcher = await installRuntime('node');
    expect(mirrorOf(mise.mock.calls[0]!)).toBe('https://nodejs.org/dist/');
    expect(registry(launcher)).toBe('-y a b');
  });

  it('tries the other source when one fails, and points the packages at it too', async () => {
    faster('nodejs.org');
    const directory = downloaded();
    mise.mockImplementation(async (_bin: string, args: string[], options: { env: Record<string, string> }) => {
      if (options.env.MISE_NODE_MIRROR_URL!.includes('nodejs.org')) throw new Error('timed out');
      return args[0] === 'where' ? directory : '';
    });
    const launcher = await installRuntime('node');
    expect(registry(launcher)).toBe('https://registry.npmmirror.com -y a b');
    expect(execFileSync(launcher, [], { env: { npm_config_registry: 'https://own.example' } }).toString().trim())
      .toBe('https://own.example');
  });

  it('says it is setting up once the download is over', async () => {
    faster('nodejs.org');
    const directory = downloaded();
    mise.mockImplementation(async (_bin: string, args: string[], options: { onOutput: (line: string) => void }) => {
      if (args[0] === 'where') return directory;
      options.onOutput('node@24.0.0  downloading  1.0s  1.0/2.0 MB');
      options.onOutput('node@24.0.0  extracting node.tar.gz');
      return '';
    });
    const seen: unknown[] = [];
    await installRuntime('node', (progress) => seen.push(progress.step));
    expect(seen).toEqual(['runtime', 'setup', 'setup']);
  });

  it('says why when neither source works', async () => {
    faster('nodejs.org');
    mise.mockRejectedValue(new Error('offline'));
    await expect(installRuntime('node')).rejects.toThrow('offline');
    expect(mise).toHaveBeenCalledTimes(2);
  });
});

describe.runIf(posix)('installing uv', () => {
  it('installs its Python too, from where uv came, before a connector starts', async () => {
    sample.mockImplementation(async (url: string) => ({ bytesPerSecond: url.includes('tsinghua') ? 100 : 1 }));
    const directory = mkdtempSync(path.join(home, 'download-'));
    const bin = path.join(directory, 'uv-0.14.0.data', 'scripts');
    mkdirSync(bin, { recursive: true });
    writeFileSync(path.join(bin, 'uvx'), '#!/bin/sh\n');
    mise.mockImplementation(async (_bin: string, args: string[]) => (args[0] === 'where' ? directory : ''));
    await installRuntime('uv');
    const python = exec.mock.calls.find((call) => String(call[0]) === path.join(bin, 'uv'))!;
    expect(python[1]).toEqual(['python', 'install', '3.12', '--no-bin', '--no-registry']);
    expect((python[2] as { env: Record<string, string> }).env.UV_PYTHON_INSTALL_MIRROR).toContain('npmmirror');
  });
});

describe.runIf(posix)('a registry of the person’s own', () => {
  it('is not replaced by the China copy', async () => {
    sample.mockImplementation(async (url: string) => ({ bytesPerSecond: url.includes('npmmirror') ? 100 : 1 }));
    const directory = downloaded();
    mise.mockImplementation(async (_bin: string, args: string[]) => (args[0] === 'where' ? directory : ''));
    writeFileSync(path.join(home, '.npmrc'), 'registry=https://corp.example\n');
    const launcher = await installRuntime('node');
    expect(execFileSync(launcher, ['x'], { env: {} }).toString().trim()).toBe('x');
  });
});

describe('the Windows launcher', () => {
  it('writes every path relative to itself and keeps the person’s own settings', () => {
    const script = connectorLauncher('C:\\Users\\张三\\.gugu\\agents\\mise\\node\\npx.cmd',
      'C:\\Users\\张三\\.gugu\\agents\\mise\\node', { npm_config_registry: 'https://mirror.example' }, 'win32',
      'C:\\Users\\张三\\.gugu\\agents\\connector-bin');
    expect(script).toBe('@echo off\r\nset "PATH=%~dp0..\\mise\\node;%PATH%"\r\n'
      + 'if not defined npm_config_registry set "npm_config_registry=https://mirror.example"\r\n'
      + '"%~dp0..\\mise\\node\\npx.cmd" %*\r\n');
  });
});

describe('the reason a start failed', () => {
  it('is the line naming the error, not whatever the program said last', () => {
    expect(errorLine('Traceback (most recent call last):\n  File "a.py"\nImportError: cannot import name x\n'))
      .toBe('ImportError: cannot import name x');
    expect(errorLine('npm error code E404\nnpm error 404 Not Found - GET https://r/x\nnpm error A complete log of this run can be found in: /x\n'))
      .toBe('npm error 404 Not Found - GET https://r/x');
    expect(errorLine('starting\nmissing API key\n')).toBe('missing API key');
  });
});
