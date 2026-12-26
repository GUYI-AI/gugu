import { messageForUser } from '@/lib/userFacingError';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import JSZip from 'jszip';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EXTENSION_API_VERSION } from '@shared/extensions/manifest';

vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => '/nowhere', getPath: () => '/nowhere' } }));
vi.mock('@main/lib/logger', () => ({ log: { error: vi.fn(), warn: vi.fn(), debug: vi.fn(), info: vi.fn() } }));

const { AppsService } = await import('./apps-service');
const { packInstalledApp } = await import('./app-archive');
const { log } = await import('@main/lib/logger');

function bundle(dir: string, page: string) {
  mkdirSync(path.join(dir, 'lib'), { recursive: true });
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    id: 'reader', name: 'Reader', author: 'someone', version: '1.0.0', apiVersion: EXTENSION_API_VERSION, defaultLocale: 'en',
    platforms: ['desktop'], entry: 'index.html', permissions: { capabilities: ['files:read'] }, contributes: { tabs: [{ name: 'main', title: 'Reader' }] },
  }));
  writeFileSync(path.join(dir, 'index.html'), page);
  writeFileSync(path.join(dir, 'lib', 'core.js'), 'export const one = 1\n');
}

let base: string;
let service: InstanceType<typeof AppsService>;
beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), 'gugu-app-install-'));
  service = new AppsService(path.join(base, 'apps'));
});
const installedDir = () => path.join(base, 'apps', 'reader');
const install = (dir: string, origin: 'attachment' | 'market') => service.installFromDirectory(dir, service.inspectDirectory(dir).manifestDigest, origin);

describe('installing over an App', () => {
  it('takes a package Gugu unpacked itself without copying it, over an App and as the first install', async () => {
    for (const page of ['<p>first</p>', '<p>second</p>']) {
      const dir = path.join(base, 'unpacked');
      bundle(dir, page);
      const file = statSync(path.join(dir, 'index.html')).ino;
      const { rootDir } = await service.installUnpacked(dir, service.inspectDirectory(dir).manifestDigest, 'market');
      expect(readFileSync(path.join(rootDir, 'index.html'), 'utf8')).toBe(page);
      expect(statSync(path.join(rootDir, 'index.html')).ino).toBe(file);
      expect(existsSync(dir)).toBe(false);
    }
  });

  it('leaves the App that is there, and the package where it is, when that is not what was agreed to', async () => {
    bundle(path.join(base, 'old'), '<p>old</p>');
    bundle(path.join(base, 'new'), '<p>new</p>');
    install(path.join(base, 'old'), 'market');
    await expect(service.installUnpacked(path.join(base, 'new'), 'another digest', 'market')).rejects.toThrow('changed after its permissions were shown');
    expect(existsSync(path.join(base, 'new', 'index.html'))).toBe(true);
    expect(readFileSync(path.join(service.get('reader').rootDir, 'index.html'), 'utf8')).toBe('<p>old</p>');
  });

  it('replaces the files when only the code differs', () => {
    bundle(path.join(base, 'old'), '<p>old</p>');
    bundle(path.join(base, 'new'), '<p>new</p>');
    install(path.join(base, 'old'), 'attachment');

    install(path.join(base, 'new'), 'market');

    expect(readFileSync(path.join(service.get('reader').rootDir, 'index.html'), 'utf8')).toBe('<p>new</p>');
    expect(service.origins().reader).toBe('market');
  });
});

describe('the files of an App', () => {
  const apps = () => path.join(base, 'apps');
  const pageOf = (dir: string) => readFileSync(path.join(dir, 'index.html'), 'utf8');
  /** Installs the App with this page; every one of them is the same version. */
  const put = (page: string) => {
    const dir = path.join(base, `source-${page}`);
    bundle(dir, page);
    return install(dir, 'market').rootDir;
  };
  const start = () => {
    service = new AppsService(apps());
    return service.sweepInstalls();
  };

  it('stay as they are for a session that has them when the App is updated; the next one gets the new code of the same version', () => {
    const [first, second, third] = [put('one'), put('two'), put('three')];
    expect([first, second, third].map(pageOf)).toEqual(['one', 'two', 'three']);
    expect(first).toBe(installedDir());
    expect(service.get('reader').rootDir).toBe(third);
    expect(new AppsService(apps()).get('reader').rootDir).toBe(third);
    expect(service.list().extensions.map(({ rootDir }) => rootDir)).toEqual([third]);
  });

  it('go at the next start when nothing runs from them, without a look inside; the first install stays', async () => {
    const [first, second, third] = [put('one'), put('two'), put('three')];
    mkdirSync(path.join(apps(), '.staging-reader-1'));
    // A link to nowhere in the place of a file: whoever read the App's files would notice.
    rmSync(path.join(third, 'lib', 'core.js'));
    symlinkSync(path.join(base, 'nowhere'), path.join(third, 'lib', 'core.js'));
    await start();
    expect([first, second, third].map((dir) => existsSync(dir))).toEqual([true, false, true]);
    expect(existsSync(path.join(apps(), '.staging-reader-1'))).toBe(false);
    expect(service.get('reader').rootDir).toBe(third);
  });

  it('an update that did not come to its end leaves the App as it was', () => {
    const now = put('one');
    bundle(path.join(apps(), '.installs', 'reader', 'abcd'), 'half');
    expect(new AppsService(apps()).get('reader').rootDir).toBe(now);
  });

  it.each([
    ['before the record says so, it runs what it ran', 'variantsFile', 'read', 'two'],
    ['after the record says so, it runs the new files', 'originsFile', 'write', 'three'],
  ] as const)('an update that fails %s', async (_when, file, step, page) => {
    put('one');
    put('two');
    const failing = vi.spyOn((service as unknown as Record<typeof file, { read(): unknown; write(): void }>)[file], step)
      .mockImplementation(() => { throw new Error('no space left'); });
    // `variantsFile` is read once more before anything is put here.
    if (step === 'read') failing.mockImplementationOnce(() => ({}));
    expect(() => put('three')).toThrow('no space left');
    failing.mockRestore();

    expect(pageOf(service.get('reader').rootDir)).toBe(page);
    await service.sweepInstalls();
    expect(pageOf(service.get('reader').rootDir)).toBe(page);
    expect(readdirSync(path.join(apps(), '.installs', 'reader'))).toHaveLength(1);
  });

  it('uninstalled, it is gone at once, and its files once its programs have exited', async () => {
    const [first, second] = [put('one'), put('two')];
    service.uninstall('reader');
    expect(service.isInstalled('reader')).toBe(false);
    expect(new AppsService(apps()).list()).toEqual({ extensions: [], invalid: [] });
    expect([first, second].map(pageOf)).toEqual(['one', 'two']);
    await service.removeUninstalled('reader');
    expect([first, second].map((dir) => existsSync(dir))).toEqual([false, false]);
    expect(put('three')).toBe(first);
    expect(pageOf(service.get('reader').rootDir)).toBe('three');
  });

  it('uninstalled in a run that ended before its files went, they go at the next start', async () => {
    const [first, second] = [put('one'), put('two')];
    service.uninstall('reader');
    await start();
    expect([first, second].map((dir) => existsSync(dir))).toEqual([false, false]);
    expect(service.isInstalled('reader')).toBe(false);
  });

  it('installed again before the old files went, it keeps the new ones', async () => {
    put('one');
    service.uninstall('reader');
    const again = put('two');
    await service.removeUninstalled('reader');
    expect(service.get('reader').rootDir).toBe(again);
    expect(pageOf(again)).toBe('two');
  });

  it('an older Gugu that updates the App has the last word', async () => {
    put('one');
    put('two');
    // It knows `<id>/` only, and replaces that; its version is another.
    rmSync(installedDir(), { recursive: true });
    bundle(installedDir(), 'from the older Gugu');
    const manifest = path.join(installedDir(), 'manifest.json');
    writeFileSync(manifest, readFileSync(manifest, 'utf8').replace('1.0.0', '1.1.0'));
    await start();
    expect(pageOf(service.get('reader').rootDir)).toBe('from the older Gugu');
    expect(readdirSync(path.join(apps(), '.installs', 'reader'))).toEqual([]);
  });

  it('are shared as they were installed, without what its programs left beside them', async () => {
    put('one');
    const now = put('two');
    mkdirSync(path.join(now, 'lib', '__pycache__'));
    writeFileSync(path.join(now, 'lib', '__pycache__', 'core.pyc'), 'x');
    writeFileSync(path.join(now, '.gugu-shipped'), 'x');
    const { files } = await JSZip.loadAsync((await packInstalledApp(service, 'reader')).bytes);
    expect(Object.keys(files).sort()).toEqual(['index.html', 'lib/core.js', 'manifest.json']);
  });

  it('a damaged record of what is current leaves every App there, as first installed, and the next update puts it right', async () => {
    const first = put('one');
    put('two');
    writeFileSync(path.join(apps(), '.current.json'), '{"reader":');
    vi.mocked(log.error).mockClear();
    await start();
    expect(service.get('reader').rootDir).toBe(first);
    expect(log.error).toHaveBeenCalled();
    expect(pageOf(put('three'))).toBe('three');
    expect(pageOf(service.get('reader').rootDir)).toBe('three');
  });

  it('a record that cannot be read now is not written over, and nothing is removed by it', async () => {
    const [first, second] = [put('one'), put('two')];
    const record = path.join(apps(), '.current.json'), kept = readFileSync(record, 'utf8');
    rmSync(record);
    mkdirSync(record); // Reading it fails, as when another program holds it.
    await expect(start()).rejects.toThrow('EISDIR');
    expect(service.get('reader').rootDir).toBe(first);
    expect(() => put('three')).toThrow('EISDIR');
    rmSync(record, { recursive: true });
    writeFileSync(record, kept);
    expect(service.get('reader').rootDir).toBe(second);
  });
});

it('keeps the first field error and the 280-character limit for an invalid installed manifest', () => {
  mkdirSync(installedDir(), { recursive: true });
  writeFileSync(path.join(installedDir(), 'manifest.json'), '{}');
  const notice = messageForUser(service.list().invalid[0]!.reason);
  expect(notice).toMatch(/^Invalid manifest: id: .+; name: /);
  expect(notice).toHaveLength(280);
});
