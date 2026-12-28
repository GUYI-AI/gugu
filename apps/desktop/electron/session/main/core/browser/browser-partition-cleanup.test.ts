import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  accountBrowserPrefix, BROWSER_ISOLATED_PROFILE_ID, browserPartitionForProfile, browserProfilePartition, makeBrowserSessionIdentity,
} from '@shared/browser';
import { appPartition } from '@shared/extensions/partition';
import {
  listPersistedBrowserPartitions,
  renamePartitionDirs,
} from './browser-partition-cleanup';

const ACCOUNT_A = 'aaaaaaaa-68ac-4a6a-87b8-c0a71eb8a6cb';
const ACCOUNT_B = 'bbbbbbbb-68ac-4a6a-87b8-c0a71eb8a6cb';
const PROJECT = '11111111-f534-4e92-968d-e092285706d4';
const CHAT = '22222222-f534-4e92-968d-e092285706d4';
const SESSION = '7ff1e5fe-f534-4e92-968d-e092285706d4';
const LONG_PROFILE = 'a-profile-with-a-rather-long-name-somebody-typed';

/** The folder the page asks for now. */
const dirOf = (accountId: string | null, profile: string, sessionId = SESSION) =>
  browserPartitionForProfile(makeBrowserSessionIdentity({ projectId: PROJECT, workspaceId: CHAT, sessionId }), profile, accountId).slice('persist:'.length);

const shown = vi.hoisted(() => ({ account: null as string | null, userData: '/nonexistent-user-data' }));
vi.mock('electron', () => ({ app: { getPath: () => shown.userData } }));
vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const created: string[] = [];

/** 一个 `userData/Partitions` 目录,每个分区里放一份 Cookies,用来确认数据跟着目录走。 */
function partitionsDir(partitions: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'gugu-partitions-'));
  created.push(dir);
  for (const [name, cookies] of Object.entries(partitions)) {
    mkdirSync(join(dir, name));
    writeFileSync(join(dir, name, 'Cookies'), cookies);
  }
  return dir;
}

afterEach(() => {
  Object.assign(shown, { account: null, userData: '/nonexistent-user-data' });
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('renamePartitionDirs', () => {
  it('gives every folder of an earlier naming the name the page asks for now, with its data', () => {
    const old: [string, string][] = [
      ['gugu-browser-profile', dirOf(null, 'default')],
      ['gugu-browser-profile-work', dirOf(null, 'work')],
      [`gugu-browser-isolated-${PROJECT}-${CHAT}-${SESSION}`, dirOf(null, BROWSER_ISOLATED_PROFILE_ID)],
      [`gugu-browser-isolated-${PROJECT}-${CHAT}-unknown`, dirOf(null, BROWSER_ISOLATED_PROFILE_ID, '')],
      [`gugu-browser-account-${ACCOUNT_A}-profile`, dirOf(ACCOUNT_A, 'default')],
      [`gugu-browser-account-${ACCOUNT_A}-profile-${LONG_PROFILE}`, dirOf(ACCOUNT_A, LONG_PROFILE)],
      [`gugu-browser-account-${ACCOUNT_A}-isolated-${SESSION}`, dirOf(ACCOUNT_A, BROWSER_ISOLATED_PROFILE_ID)],
      [`gugu-browser-account-${ACCOUNT_B}-isolated-${CHAT}`, dirOf(ACCOUNT_B, BROWSER_ISOLATED_PROFILE_ID, '')],
      ['emdash-browser-profile-old', dirOf(null, 'old')],
    ];
    const dir = partitionsDir(Object.fromEntries(old.map(([name]) => [name, name])));

    renamePartitionDirs(dir);

    expect(readdirSync(dir).sort()).toEqual(old.map(([, now]) => now).sort());
    for (const [before, now] of old) expect(readFileSync(join(dir, now, 'Cookies'), 'utf8')).toBe(before);
  });

  it('keeps every name within what Windows leaves under userData', () => {
    for (const account of [null, ACCOUNT_A]) {
      for (const profile of ['default', 'sixteen-chars-ok', 'x'.repeat(64), BROWSER_ISOLATED_PROFILE_ID]) {
        expect(dirOf(account, profile).length).toBeLessThanOrEqual(33);
      }
    }
    expect(new Set([dirOf(ACCOUNT_A, 'default'), dirOf(ACCOUNT_B, 'default'), dirOf(null, 'default')]).size).toBe(3);
  });

  it('leaves both folders when the new name already has one; the later naming takes the name', () => {
    const current = dirOf(null, 'default');
    const dir = partitionsDir({ 'emdash-browser-profile': 'oldest', 'gugu-browser-profile': 'newer' });

    renamePartitionDirs(dir);

    expect(readdirSync(dir).sort()).toEqual(['emdash-browser-profile', current].sort());
    expect(readFileSync(join(dir, current, 'Cookies'), 'utf8')).toBe('newer');
    expect(readFileSync(join(dir, 'emdash-browser-profile', 'Cookies'), 'utf8')).toBe('oldest');
  });

  it('leaves per-tab folders and anything that is not a partition of ours', () => {
    const names = ['emdash-browser-tab-1', 'gugu-browser-tab-2', 'something-else'];
    const dir = partitionsDir(Object.fromEntries(names.map((name) => [name, 'x'])));

    renamePartitionDirs(dir);

    expect(readdirSync(dir).sort()).toEqual(names);
  });

  it('gives an App’s folder its name, the computer’s and each account’s', () => {
    const named = [['paper-desk', null], ['paper-desk', ACCOUNT_A], ['an-app-with-a-long-name', ACCOUNT_B]] as const;
    const dir = partitionsDir(Object.fromEntries(named.map(([app, account]) => [`gugu-extension-${account ? `${account}.` : ''}${app}`, `${app} ${account}`])));

    renamePartitionDirs(dir);

    const names = named.map(([app, account]) => appPartition(app, account).slice('persist:'.length));
    expect(readdirSync(dir).sort()).toEqual([...names].sort());
    expect(names.map((name) => readFileSync(join(dir, name, 'Cookies'), 'utf8'))).toEqual(named.map(([app, account]) => `${app} ${account}`));
  });

  // A dangling link where the folder should go: the rename fails there for root too.
  it.skipIf(process.platform === 'win32')('throws when a folder cannot be renamed, and leaves it', () => {
    const dir = partitionsDir({ 'gugu-browser-profile': 'session' });
    symlinkSync(join(dir, 'nowhere'), join(dir, dirOf(null, 'default')));

    expect(() => renamePartitionDirs(dir)).toThrow(/Could not rename .*gugu-browser-profile/);
    expect(readFileSync(join(dir, 'gugu-browser-profile', 'Cookies'), 'utf8')).toBe('session');
  });

  it('does nothing when there is no Partitions directory yet', () => {
    expect(() => renamePartitionDirs(join(tmpdir(), 'gugu-no-partitions-here'))).not.toThrow();
  });
});

describe('explicit browsing-data cleanup', () => {
  it('retains every old partition and includes it only when the person clears browsing data', async () => {
    const profile = dirOf(null, 'default'), isolated = dirOf(null, BROWSER_ISOLATED_PROFILE_ID);
    const dir = partitionsDir({
      'emdash-browser-tab-1': 'x',
      'gugu-browser-tab-2': 'x',
      'emdash-browser-profile': 'kept because its new twin already existed',
      [profile]: 'keep',
      [isolated]: 'keep',
      'a-0-paper-desk': 'keep',
    });

    renamePartitionDirs(dir);
    const persisted = await listPersistedBrowserPartitions(null, dir);

    const kept = ['emdash-browser-profile', 'emdash-browser-tab-1', isolated, profile, 'gugu-browser-tab-2'];
    expect(readdirSync(dir).sort()).toEqual([...kept, 'a-0-paper-desk'].sort());
    expect(readFileSync(join(dir, 'emdash-browser-tab-1', 'Cookies'), 'utf8')).toBe('x');
    expect(readFileSync(join(dir, 'gugu-browser-tab-2', 'Cookies'), 'utf8')).toBe('x');
    expect(persisted.sort()).toEqual(kept.map((name) => `persist:${name}`).sort());

    const clear = vi.fn(async (_kind: string, _partitions: readonly string[]) => true);
    const inert: unknown = new Proxy(function () { return inert; }, {
      get: (_target, key) => key === 'then' ? undefined : key === Symbol.iterator ? function* () {} : inert,
    });
    const live = (account: string | null) => `persist:${dirOf(account, BROWSER_ISOLATED_PROFILE_ID, CHAT)}`;
    const registered = [live(null)];
    const imports: Record<string, Record<string, unknown>> = {
      '@shared/lib/ipc/rpc': { createRPCController: (controller: unknown) => controller },
      '@shared/browser': { DEFAULT_BROWSER_PROFILE_ID: 'default', accountBrowserPrefix, browserProfilePartition, isBrowsingDataKind: (kind: string) => kind === 'all' },
      '@main/core/browser/browser-webcontents-registry': { browserWebContentsRegistry: { registeredPartitions: registered, clearBrowsingData: clear } },
      './browser-partition-cleanup': { listPersistedBrowserPartitions: (account: string | null) => listPersistedBrowserPartitions(account, dir) },
      '@main/core/apps/apps-root': { pageStorageAccount: () => shown.account },
    };
    const entry = join(__dirname, 'controller.ts');
    const compiled = ts.transpileModule(readFileSync(entry, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const requireBuiltin = createRequire(import.meta.url);
    const module = { exports: {} as { browserController: { clearBrowsingData: (kind: string, profileIds: string[]) => Promise<void> } } };
    // Vite supplies import.meta.env in the app; the CommonJS VM receives the same environment explicitly.
    runInNewContext(compiled.outputText.replaceAll('import.meta.env', 'testImportMetaEnv'), {
      testImportMetaEnv: { DEV: false },
      require: (id: string) => id.startsWith('node:') ? requireBuiltin(id)
        : new Proxy(imports[id] ?? {}, { get: (target, key) => key in target ? target[key as string] : inert }),
      module, exports: module.exports,
    });
    expect(clear).not.toHaveBeenCalled();
    await module.exports.browserController.clearBrowsingData('all', ['work']);
    expect(clear).toHaveBeenCalledOnce();
    expect(clear).toHaveBeenCalledWith('all', expect.arrayContaining([
      ...persisted, browserProfilePartition('default', null), browserProfilePartition('work', null), live(null),
    ]));
    const targets = clear.mock.calls[0] as unknown as [string, string[]];
    expect(new Set(targets[1]).size).toBe(targets[1].length);
    expect(targets[1]).not.toContain('persist:a-0-paper-desk');

    // An account is shown while a page of the one before it is still registered.
    shown.account = 'b';
    registered.splice(0, 1, live('a'), live('b'));
    await module.exports.browserController.clearBrowsingData('all', ['work']);
    expect((clear.mock.calls[1] as unknown as [string, string[]])[1].sort()).toEqual([
      live('b'), browserProfilePartition('default', 'b'), browserProfilePartition('work', 'b'),
    ].sort());
  });

  it('of an account: its own, and the ones from before accounts had theirs when it was the one signed in then', async () => {
    const aProfile = dirOf(ACCOUNT_A, 'default'), aPage = dirOf(ACCOUNT_A, BROWSER_ISOLATED_PROFILE_ID), bProfile = dirOf(ACCOUNT_B, 'default');
    const profile = dirOf(null, 'default'), page = dirOf(null, BROWSER_ISOLATED_PROFILE_ID);
    // Where both namings had a folder, the account's old one is still its own to clear.
    const aLeft = `gugu-browser-account-${ACCOUNT_A}-profile`;
    const dir = partitionsDir(Object.fromEntries([aProfile, aPage, aLeft, bProfile, profile, 'emdash-browser-tab-1', page, appPartition('paper-desk', ACCOUNT_A).slice('persist:'.length)].map((name) => [name, ''])));
    const of = async (account: string | null) => (await listPersistedBrowserPartitions(account, dir)).map((name) => name.slice('persist:'.length)).sort();
    shown.userData = partitionsDir({});
    writeFileSync(join(shown.userData, 'accounts-before.json'), JSON.stringify({ accounts: [], signedIn: ACCOUNT_A }));
    expect(await of(ACCOUNT_A)).toEqual(['emdash-browser-tab-1', aProfile, aPage, aLeft, profile].sort());
    expect(await of(ACCOUNT_B)).toEqual([bProfile]);
    // The accounts' sessions run in the window: the computer's only.
    expect(await of(null)).toEqual(['emdash-browser-tab-1', page, profile].sort());
  });

  it('an absent partition directory is empty, but an inspection failure is not an empty successful cleanup', async () => {
    const dir = partitionsDir({});
    expect(await listPersistedBrowserPartitions(null, join(dir, 'missing'))).toEqual([]);
    const file = join(dir, 'not-a-directory');
    writeFileSync(file, 'not a readable partition directory');
    await expect(listPersistedBrowserPartitions(null, file)).rejects.toMatchObject({ code: 'ENOTDIR' });
  });
});
