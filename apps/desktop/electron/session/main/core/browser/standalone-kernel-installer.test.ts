import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apps = vi.hoisted(() => ({ installed: true, enabled: true, rootDir: '', manifestDigest: 'v1' }));
vi.mock('../apps/apps-root', () => ({
  appsService: () => ({ isInstalled: () => apps.installed, isEnabled: () => apps.enabled, get: () => apps }),
}));
vi.mock('../../../../foundation/egress/installer', () => ({
  installerEnvironment: async (_origin: string, source: NodeJS.ProcessEnv) => ({ ...source, HTTPS_PROXY: 'http://proxy.test:3128' }),
}));

import { engineInstaller, installStandaloneKernel, readStandaloneKernelAsset, StandaloneInstallerError } from './standalone-kernel-installer';

const asset = { version: '155.0.8059.12', revision: '1247', bytes: 2000, sha256: 'a'.repeat(64) };
let dir: string;
let root: string;

/** A stand-in for Computer Use's install-browser.mjs: prints `lines` (a function of its argv and env) and exits. */
async function installer(body: string): Promise<string> {
  const program = path.join(dir, 'app', 'program', 'lib', 'install-browser.mjs');
  await mkdir(path.dirname(program), { recursive: true });
  await writeFile(program, `const [command, , target] = process.argv.slice(2);\nconst print = (line) => process.stdout.write(JSON.stringify(line) + '\\n');\n${body}\n`);
  return program;
}
const done = (overrides = '') => `print({ event: 'done', directory: target + '/chromium-1247', executablePath: target + '/chromium-1247/chrome', browserVersion: '155.0.8059.12', revision: '1247', sha256: '${'a'.repeat(64)}', diskBytes: 4096, alreadyInstalled: false${overrides} });`;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'standalone-installer-'));
  root = path.join(dir, 'BrowserKernels');
  Object.assign(apps, { installed: true, enabled: true, rootDir: path.join(dir, 'app') });
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe('the Computer Use installer', () => {
  it('is found only in an installed, turned-on Computer Use that ships it', async () => {
    expect(engineInstaller()).toEqual({ provider: 'outdated', program: null });
    const program = await installer('');
    expect(engineInstaller()).toEqual({ provider: 'ready', program, digest: 'v1' });
    apps.enabled = false;
    expect(engineInstaller()).toEqual({ provider: 'disabled', program: null });
    apps.installed = false;
    expect(engineInstaller()).toEqual({ provider: 'missing', program: null });
  });

  it('reads what would be downloaded, or that this computer has no build', async () => {
    const program = await installer(`print(process.env.GUGU_TEST_UNSUPPORTED ? { event: 'info', supported: false, reason: 'no build' }
      : { event: 'info', supported: true, browserVersion: '155.0.8059.12', revision: '1247', archiveBytes: 2000, sha256: '${'a'.repeat(64)}' });`);
    expect(await readStandaloneKernelAsset(program)).toEqual(asset);
    vi.stubEnv('GUGU_TEST_UNSUPPORTED', '1');
    expect(await readStandaloneKernelAsset(program)).toBeNull();
    vi.unstubAllEnvs();
  });

  it('runs an installer reached through a link, which checks it was started by its own resolved path', async () => {
    await installer(`import { fileURLToPath } from 'node:url';
      if (process.argv[1] === fileURLToPath(import.meta.url)) print({ event: 'info', supported: true, browserVersion: '155.0.8059.12', revision: '1247', archiveBytes: 2000, sha256: '${'a'.repeat(64)}' });`);
    // A junction on Windows, where a directory link needs no rights.
    await symlink(path.join(dir, 'app'), path.join(dir, 'linked'), 'junction');
    expect(await readStandaloneKernelAsset(path.join(dir, 'linked', 'program', 'lib', 'install-browser.mjs'))).toEqual(asset);
  });

  it('installs into the host folder with the egress proxy, reporting real bytes then installing', async () => {
    const program = await installer(`if (command !== 'install' || process.env.HTTPS_PROXY !== 'http://proxy.test:3128' || process.env.ELECTRON_RUN_AS_NODE !== '1') process.exit(3);
      print({ event: 'progress', phase: 'download', url: 'u', receivedBytes: 1000, totalBytes: 2000 });
      print({ event: 'progress', phase: 'extract' });
      print({ event: 'progress', phase: 'verify' });
      ${done()}`);
    const progress = vi.fn();
    const installation = await installStandaloneKernel({ program, root, asset, signal: new AbortController().signal, progress });
    expect(installation).toEqual({ version: '155.0.8059.12', revision: '1247', directory: `${root}/chromium-1247`, executablePath: `${root}/chromium-1247/chrome`, sha256: 'a'.repeat(64), installedBytes: 4096 });
    expect(progress.mock.calls.map(([value]) => value)).toEqual([
      { stage: 'downloading', receivedBytes: 1000, totalBytes: 2000 },
      { stage: 'installing', receivedBytes: 2000, totalBytes: 2000 },
      { stage: 'installing', receivedBytes: 2000, totalBytes: 2000 },
    ]);
  });

  it('refuses the installer\'s error, an answer that is not its own pin, and a folder outside the host\'s', async () => {
    const install = async (body: string) => installStandaloneKernel({ program: await installer(body), root, asset, signal: new AbortController().signal, progress: () => {} });
    await expect(install(`print({ event: 'error', code: 'hash-mismatch', message: 'archive differs' }); process.exit(1);`))
      .rejects.toEqual(new StandaloneInstallerError('hash-mismatch', 'archive differs'));
    await expect(install(done(`, sha256: '${'b'.repeat(64)}'`))).rejects.toThrow('not the pinned 1247');
    await expect(install(done(`, executablePath: '/elsewhere/chrome'`))).rejects.toThrow('outside');
    await expect(install(done(`, directory: '/elsewhere/chromium-1247'`))).rejects.toThrow('outside');
    await expect(install(`process.stderr.write('boom'); process.exit(2);`)).rejects.toThrow('exited with 2: boom');
  });

  it('cancelling stops the installer', async () => {
    const pidFile = path.join(dir, 'pid');
    const program = await installer(`require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
      print({ event: 'progress', phase: 'download', url: 'u', receivedBytes: 1, totalBytes: 2000 }); setInterval(() => {}, 1000);`.replace('require(', '(await import("node:module")).createRequire(import.meta.url)('));
    const cancellation = new AbortController();
    const installing = installStandaloneKernel({ program, root, asset, signal: cancellation.signal, progress: () => cancellation.abort(new Error('cancelled')) });
    await expect(installing).rejects.toThrow('cancelled');
    const pid = Number(await readFile(pidFile, 'utf8'));
    expect(() => process.kill(pid, 0)).toThrow();
  });

  it.each(['{"event":', 'not-json\n', '{"event":"done"}\n', 'null\n'])('rejects malformed or truncated output %s', async text => {
    const program = await installer(`process.stdout.write(${JSON.stringify(text)});`);
    await expect(readStandaloneKernelAsset(program)).rejects.toThrow('Invalid Computer Use installer output');
  });
  it('bounds info when a provider never replies', async () => {
    const program = await installer('setInterval(() => {}, 1000);');
    await expect(readStandaloneKernelAsset(program, 250)).rejects.toMatchObject({ name: 'TimeoutError' });
  });

  it('checks the active App again immediately before launching the installer', async () => {
    const program = await installer(done());
    await expect(installStandaloneKernel({
      program, root, asset, signal: new AbortController().signal, progress: () => {},
      beforeSpawn: () => { throw new Error('App replaced'); },
    })).rejects.toThrow('App replaced');
  });
});
