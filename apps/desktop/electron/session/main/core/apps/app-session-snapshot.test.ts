import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EXTENSION_API_VERSION } from '@shared/extensions/manifest';
import { ensureSessionSnapshot, installedBundleId, pruneSessionSnapshots, sessionSnapshotDir } from './app-session-snapshot';

vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => '/nowhere', getPath: () => '/nowhere' } }));
vi.mock('@main/lib/logger', () => ({ log: { error: vi.fn(), warn: vi.fn(), debug: vi.fn(), info: vi.fn() } }));

const { AppsService } = await import('./apps-service');

const ID = 'notes';
const TOOLS = path.join('lib', 'tools.js');

let root: string;
let profile: string;
let service: InstanceType<typeof AppsService>;

/** Installs the App with `code` in its program; the manifest, so also the version, stays the same. */
function install(code: string): string {
  const source = path.join(root, 'source');
  fs.mkdirSync(path.join(source, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(source, 'manifest.json'), JSON.stringify({
    id: ID, name: 'Notes', author: 'someone', version: '1.0.0', apiVersion: EXTENSION_API_VERSION, defaultLocale: 'en',
    platforms: ['desktop'], entry: 'index.html', permissions: { capabilities: ['files:read'] }, contributes: { tabs: [{ name: 'main', title: 'Notes' }] },
  }));
  fs.writeFileSync(path.join(source, 'index.html'), 'page');
  fs.writeFileSync(path.join(source, TOOLS), code);
  return service.installFromDirectory(source, service.inspectDirectory(source).manifestDigest, 'market').rootDir;
}

/** The copy a session that starts now runs from. */
const copyNow = (dir = profile): string => {
  const { rootDir } = new AppsService(path.join(dir, 'apps')).get(ID);
  return ensureSessionSnapshot(rootDir, sessionSnapshotDir(dir, ID, installedBundleId(rootDir)));
};
const codeOf = (copy: string): string => fs.readFileSync(path.join(copy, TOOLS), 'utf8');
/** What gugu does with the copies at its next start. */
const start = (dir = profile): void => pruneSessionSnapshots(dir, new Map(new AppsService(path.join(dir, 'apps')).list().extensions
  .map(({ manifest, rootDir }) => [manifest.id, installedBundleId(rootDir)])));
const copies = (dir = profile): string[] => fs.readdirSync(path.dirname(sessionSnapshotDir(dir, ID, 'any')));

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'app-session-snapshot-')));
  profile = path.join(root, 'profile');
  service = new AppsService(path.join(profile, 'apps'));
});
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

describe('the copy of an App a session runs from', () => {
  it('stays readable for a session that has it when the App is replaced; a new session gets the new code of the same version', () => {
    install('first');
    const before = copyNow();
    install('second');
    const after = copyNow();
    expect(after).not.toBe(before);
    expect(codeOf(before)).toBe('first');
    expect(codeOf(after)).toBe('second');
  });

  it('is the only one left after the next start, and the next session runs from it again', () => {
    install('first');
    copyNow();
    install('second');
    const now = copyNow();
    start();
    expect(copies()).toEqual([path.basename(now)]);
    expect(copyNow()).toBe(now);
  });

  it('is never the one of an earlier install: each lands later than the one it replaces, also after the clock went back', () => {
    const ahead = Date.now() / 1000 + 3600;
    fs.utimesSync(install('first'), ahead, ahead);
    copyNow();
    const second = fs.statSync(install('second')).mtimeMs;
    expect(second).toBeGreaterThan(ahead * 1000);
    expect(codeOf(copyNow())).toBe('second');
    expect(fs.statSync(install('third')).mtimeMs).toBeGreaterThan(second);
    expect(codeOf(copyNow())).toBe('third');
  });

  it('is kept at the next start without a look inside the App', async () => {
    const installed = install('first');
    const now = copyNow();
    // A link to nowhere in the place of a file: whoever reads the App's files at start notices.
    fs.rmSync(path.join(installed, TOOLS));
    fs.symlinkSync(path.join(root, 'nowhere'), path.join(installed, TOOLS));
    vi.resetModules(); // A start remembers nothing of the last run.
    const next = await import('./app-session-snapshot');
    next.pruneSessionSnapshots(profile, new Map([[ID, next.installedBundleId(installed)]]));
    expect(copies()).toEqual([path.basename(now)]);
  });

  it('is made again where the profile was moved to another place, and copies under earlier names go', () => {
    install('first');
    copyNow();
    const moved = path.join(root, 'moved');
    fs.cpSync(profile, moved, { recursive: true });
    fs.mkdirSync(sessionSnapshotDir(moved, ID, '0123456789abcdef'), { recursive: true });
    start(moved);
    expect(copies(moved)).toEqual([]);
    expect(codeOf(copyNow(moved))).toBe('first');
    expect(copies(moved)).toHaveLength(1);
  });
});
