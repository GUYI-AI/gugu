import { sessionWorkspace } from '@shared/extensions/app-runtime-protocol';
import { verifiedFileHandle } from '../../../../../../../tests/support/verifiedFileHandle';
import { EXTENSION_API_VERSION } from '@shared/extensions/manifest';
import { appsInventoryChangedChannel, appsQuitChangedChannel } from '@shared/extensions/marketEvents';
import { createHash } from 'node:crypto';
import { existsSync, renameSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { windowOverLink } from '../../../../../../../tests/support/windowOverLink';
import * as appPrograms from './app-programs';

// behavior tab-extensions (#2374) —— controller 这一层的**接线**。
//
// 服务层知道哪些 host 还被授权,会话层会按给它的清单拦截 —— 但「控制器有没有把前者
// 交给后者」中间这一步此前没有判据。撤销权限只要漏在这里,服务层测试照样全绿、
// 会话层测试也照样全绿,而真机上开关拨了却什么都没发生。
//
// 所以这里只用真 ExtensionsService(临时目录)+ 假 session,判的是**交出去的那份清单**。

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, renameSync: vi.fn(fs.renameSync) };
});

const userDataDir = mkdtempSync(join(tmpdir(), 'gugu-ext-controller-'));

// 一个开着的 tab(#6656 卸载时 tab 还开着):真桥绑定它,它在工作副本上的监听走假 runtime。
const surface = {
  id: 7,
  session: {},
  hostWebContents: null,
  isDestroyed: () => false,
  once: () => undefined,
  on: () => undefined,
  send: () => undefined,
};

const bridgeHandlers = vi.hoisted(() => new Map<string, (event: unknown, raw: unknown) => Promise<unknown>>());
vi.mock('electron', () => ({
  app: { getPath: () => userDataDir },
  ipcMain: { handle: (channel: string, fn: (event: unknown, raw: unknown) => Promise<unknown>) => bridgeHandlers.set(channel, fn), on: () => undefined },
  webContents: { fromId: (id: number) => (id === surface.id ? surface : undefined) },
}));
// The session a page names (`{ session }`): main finds its working copy the one way it finds a session's (真源原则 13).
const sessionRoot = mkdtempSync(join(tmpdir(), 'gugu-ext-controller-ws-'));
vi.mock('@main/core/apps/app-agent-context', () => ({
  agentSessionContext: async (id: string) => ({ sessionId: id, projectId: 'p', workspaceRoot: sessionRoot }),
}));

let fileChange: ((update: { kind: 'resync' }) => void) | null = null;
let unwatched = 0;
/** 绑定 surface 时监听是异步建起来的;建起来的那一刻由这里告诉用例。 */
let watchStarted: (() => void) | undefined;
// A working copy's watch is the file tree's push for the folders the page listed (working-copy-files.ts).
vi.mock('@main/core/apps/working-copy-files', () => ({
  watchWorkingCopy: async (_place: unknown, _folder: unknown, hear: (update: { kind: 'resync' }) => void) => {
    fileChange = hear;
    watchStarted?.();
    return () => (unwatched += 1);
  },
  releaseWorkingCopies: () => undefined,
}));

const emitted: { name: string; data: unknown }[] = [];
vi.mock('@main/lib/events', () => ({
  events: {
    emit: (event: { name: string }, data: unknown) => emitted.push({ name: event.name, data }),
    on: () => () => undefined,
  },
  // The local file service hears the working copies' change stream through it (file-sync.ts).
  tapMainEvents: () => () => undefined,
}));

const configured: { extensionId: string; networkHosts: readonly string[] }[] = [];

const hardened = new Set<string>();
const reloaded: string[] = [];
const released: string[] = [];

vi.mock('../app-pages/partitions', () => ({ appIdForSession: () => [...hardened][0] ?? null }));
vi.mock('@main/core/apps/app-session', () => ({
  configureAppSession: (bundle: { extensionId: string; networkHosts: readonly string[] }) => {
    hardened.add(bundle.extensionId);
    configured.push({ extensionId: bundle.extensionId, networkHosts: [...bundle.networkHosts] });
    return {};
  },
  isAppSessionConfigured: (appId: string) => hardened.has(appId),
  releaseAppSession: (appId: string) => {
    released.push(appId);
    hardened.delete(appId);
  },
  reloadAppSurfaces: (appId: string) => {
    reloaded.push(appId);
  },
  clearAppStorage: vi.fn(async () => undefined),
  appSessionBytes: vi.fn(async () => 2048),
  clearAppSessionData: vi.fn(async (appId: string) => {
    hardened.delete(appId);
  }),
}));

vi.mock('@main/lib/logger', () => ({
  log: { error: vi.fn(), warn: vi.fn(), debug: vi.fn(), info: vi.fn() },
}));

// The chat card's Install: the download is stubbed and the consent relay records what it was asked, so a test reads
// whether the card's click alone installs a package.
const attachmentFixture = vi.hoisted(() => ({ bytes: new Uint8Array() }));
const consentRequests = vi.hoisted(() => [] as { manifest: { id: string } }[]);
vi.mock('@gugu/core/cloud/config', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getSupabaseUrl: () => 'https://db.test',
}));
// Who published a card's package (app-identity.ts): read from the identity directory, which a unit test has none of.
vi.mock('./app-files', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readAccount: async () => ({ type: 'human', owner_user_id: null, display_name: 'profile name' }),
  // #7290 A card's message, as main reads it as the person: in the group folder, published by one person; its bytes signed.
  packageReads: {
    message: async (id: string) => ({
      id, content: '[附件] x.guguext (application/vnd.gugu.extension+zip)\n[Size] 9\n[Kind] file',
      file_item_id: '44444444-4444-4444-8444-444444444444', file_blob_id: null,
      sender_user_id: '0a000000-0000-4000-8000-00000000000a',
    }),
    open: async () => verifiedFileHandle(attachmentFixture.bytes, {}, async signal => new Uint8Array(await (await fetch('https://cdn.test/ab/abab?auth_key=1', { signal })).arrayBuffer())),
  },
}));
// 「给哪些 agent」要读账号的行;这些用例没有登录态，不问(D-30 自己的读写在 app-given 的用例里判)。
// 读不到时安装会失败(owner 10-17 体检 #21),所以这里把「问」定成没有可问的，而不是靠吞错。
vi.mock('./app-given', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./app-given')>()),
  installGrant: async () => null,
  recordInstallGrant: async () => undefined,
  forgetAccountGrants: vi.fn(async () => undefined),
}));
vi.mock('./app-bridge-relay', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requestAppInstallConsent: async (request: { manifest: { id: string } }) => {
    consentRequests.push(request);
    return { outcome: 'declined' };
  },
  notifyInstalledAppsChanged: async () => undefined,
}));

// An icon as main re-encodes it: its path and size stand in for the PNG (no nativeImage here).
vi.mock('./app-icon', () => ({
  renderAppIcon: async (_rootDir: string, path: string, pixels?: number) => ({ dataUrl: `png:${path}@${pixels ?? 32}` }),
}));

import { appsController } from './controller';
import { appSurfaceBindingForTests, registerAppBridge } from './app-bridge';
import { EXTENSION_BRIDGE_CHANNEL } from '@shared/extensions/bridge-protocol';
import { packAppArchive } from './app-archive';
import { appsRoot, appsService } from './apps-root';
import { retireBrowserUse } from './first-run-apps';
import { clearAppStorage } from './app-session';
import { APP_DATA_DIR_NAME } from './app-data';
import { cloudAppMarket } from './market-catalog-root';
import { appProgramRegistry, onAppProgramNotification, stopAllAppPrograms, type AppProgram } from './app-programs';

const APP_ID = 'demo-ext';

function writeBundle(hosts: string[], tab: Record<string, unknown> = { name: 'demo', title: 'Demo' }, capabilities?: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'gugu-ext-controller-src-'));
  const bundle = join(dir, 'bundle');
  mkdirSync(bundle);
  writeFileSync(
    join(bundle, 'manifest.json'),
    JSON.stringify({
      id: APP_ID,
      name: 'Demo',
      version: '1.0.0',
      apiVersion: EXTENSION_API_VERSION, defaultLocale: 'en', platforms: ['desktop'],
      entry: 'index.html',
      permissions: { network: hosts, ...(capabilities ? { capabilities } : {}) },
      contributes: { tabs: [tab] },
    })
  );
  writeFileSync(join(bundle, 'index.html'), '<!doctype html>');
  return bundle;
}

/** What a folder's install would ask (`consent: return`): the sheet, and whether it asks anything. */
async function folderAsk(sourceDir: string): Promise<{ outcome: 'ask'; ask: { manifestDigest: string }; asks: boolean }> {
  const handed = await appsController.installFromFolder({ sourceDir, consent: { kind: 'return' } });
  expect(handed.success, handed.error).toBe(true);
  return handed.data as never;
}
/** The folder installed with the yes given to the sheet it was read from — the digest the person was shown. */
function folderGiven(sourceDir: string, digest: string) {
  return appsController.installFromFolder({ sourceDir, consent: { kind: 'given', digest } });
}

async function installViaController(hosts: string[], tab?: Record<string, unknown>, capabilities?: string[]): Promise<void> {
  const source = writeBundle(hosts, tab, capabilities);
  const inspected = await folderAsk(source);
  const installed = await folderGiven(source, inspected.ask.manifestDigest);
  expect(installed.success, installed.error).toBe(true);
}

beforeEach(async () => {
  configured.length = 0;
  reloaded.length = 0;
  released.length = 0;
  const { extensions: apps } = appsService().list();
  for (const entry of apps) await appsController.uninstall({ extensionId: entry.manifest.id });
});

describe('extensions controller', () => {
  it.each(['55555555-5555-4555-8555-555555555555', null])('invalidates the host unread association after selecting or clearing %s', async (chatId) => {
    const binding = await import('./app-unread-bindings');
    const save = vi.spyOn(binding, 'setUnreadBinding').mockResolvedValue();
    const args = { extensionId: APP_ID, name: 'main', ownerId: '11111111-1111-4111-8111-111111111111', authority: '22222222-2222-4222-8222-222222222222', chatId };
    emitted.length = 0;
    try {
      expect(await appsController.setUnreadBinding(args)).toEqual({ success: true });
      expect(save).toHaveBeenCalledExactlyOnceWith(args);
      expect(emitted.filter(event => event.name === appsInventoryChangedChannel.name)).toEqual([
        { name: appsInventoryChangedChannel.name, data: { extensionId: APP_ID } },
      ]);
    } finally { save.mockRestore(); }
  });

  it('does not announce a rejected unread selection as an authority change', async () => {
    const binding = await import('./app-unread-bindings');
    const save = vi.spyOn(binding, 'setUnreadBinding').mockRejectedValue(Object.assign(new Error('App unread authority changed'), { code: 'denied' }));
    emitted.length = 0;
    try {
      expect((await appsController.setUnreadBinding({ extensionId: APP_ID, name: 'main', ownerId: '11111111-1111-4111-8111-111111111111', authority: '22222222-2222-4222-8222-222222222222', chatId: null })).success).toBe(false);
      expect(emitted.filter(event => event.name === appsInventoryChangedChannel.name)).toEqual([]);
    } finally { save.mockRestore(); }
  });

  it('invalidates the host unread association when its permission or enabled state changes', async () => {
    const source = writeBundle([], undefined, ['chat:unread']);
    const file = join(source, 'manifest.json');
    const manifest = JSON.parse(readFileSync(file, 'utf8'));
    manifest.permissions.bindings = [{ name: 'main', kind: 'conversation', actions: ['unread'] }];
    writeFileSync(file, JSON.stringify(manifest));
    const inspected = await folderAsk(source);
    expect((await folderGiven(source, inspected.ask.manifestDigest)).success).toBe(true);
    for (const on of [false, true]) {
      emitted.length = 0;
      expect((await appsController.setPermissionGranted({ extensionId: APP_ID, permission: 'chat:unread', granted: on })).success).toBe(true);
      expect(emitted).toContainEqual({ name: appsInventoryChangedChannel.name, data: { extensionId: APP_ID } });
      emitted.length = 0;
      expect((await appsController.setEnabled({ extensionId: APP_ID, enabled: on })).success).toBe(true);
      expect(emitted).toContainEqual({ name: appsInventoryChangedChannel.name, data: { extensionId: APP_ID } });
    }
  });

  it.each(['disable', 'permission', 'uninstall'] as const)('%s interrupts an already running App program', async (action) => {
    const root = mkdtempSync(join(tmpdir(), 'gugu-app-revoke-'));
    const release = join(root, 'release');
    const script = join(root, 'server.mjs');
    writeFileSync(script, String.raw`
import { existsSync } from 'node:fs';
let buffer = '';
process.stdin.on('data', chunk => {
  buffer += chunk;
  for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
    const message = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    if (message.id === undefined) continue;
    const reply = result => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\n');
    if (message.method === 'initialize') reply({ protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'revoke', version: '1' } });
    if (message.method === 'tools/call') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/revoke/started' }) + '\n');
      const finish = () => existsSync(process.argv[2]) ? reply({ content: [{ type: 'text', text: 'completed' }] }) : setTimeout(finish, 10);
      finish();
    }
  }
});
process.stdin.on('end', () => process.exit(0));
`);
    const source = writeBundle([], undefined, ['agents:tools']);
    const manifestPath = join(source, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.contributes.mcpServers = [{ name: 'revocation-test', command: 'node', args: ['server.mjs'] }]; manifest.contributes.instructions = 'Test tools.';
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(source, 'server.mjs'), readFileSync(script));
    const inspected = await folderAsk(source);
    expect((await folderGiven(source, inspected.ask.manifestDigest)).success).toBe(true);
    const target: AppProgram = { extensionId: APP_ID, server: 'revocation-test', digest: action,
      command: process.execPath, args: [script, release], cwd: root, env: {}, dataDir: join(root, 'data') };
    let started!: () => void;
    const entered = new Promise<void>((resolve) => { started = resolve; });
    const off = onAppProgramNotification((id, server, notification) => {
      if (id === APP_ID && server === target.server && notification.method === 'notifications/revoke/started') started();
    });
    let outcome = 'pending';
    const call = appProgramRegistry.call(target, { name: 'hold' }, { signal: new AbortController().signal })
      .then(() => { outcome = 'completed'; }, () => { outcome = 'interrupted'; });
    try {
      await entered;
      const result = action === 'disable' ? await appsController.setEnabled({ extensionId: APP_ID, enabled: false })
        : action === 'permission' ? await appsController.setPermissionGranted({ extensionId: APP_ID, permission: 'agents:tools', granted: false })
          : await appsController.uninstall({ extensionId: APP_ID });
      expect(result.success).toBe(true);
      await expect.poll(() => outcome, { timeout: 1_000 }).toBe('interrupted');
      await expect(appProgramRegistry.call(target, { name: 'hold' }, { signal: new AbortController().signal }))
        .rejects.toMatchObject({ code: 'denied' });
    } finally {
      off();
      writeFileSync(release, '');
      await call;
      await stopAllAppPrograms();
    }
  });

  it('lists variant metadata with the inventory and isolates an unreadable App', async () => {
    await installViaController([]);
    const other = writeBundle([]);
    const file = join(other, 'manifest.json');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), id: 'other-app' }));
    appsService().installFromDirectory(other, appsService().inspectDirectory(other).manifestDigest, 'folder');
    const service = appsService();
    const readVariants = service.variants.bind(service);
    const failing = vi.spyOn(service, 'variants').mockImplementation((id) => {
      if (id === APP_ID) throw new Error('variant metadata unreadable');
      return readVariants(id);
    });
    try {
      const listed = await appsController.list();
      expect(listed.success, listed.error).toBe(true);
      expect(listed.data?.extensions.map(({ id }) => id).sort()).toEqual([APP_ID, 'other-app'].sort());
      expect(listed.data?.variants).toEqual({ 'other-app': { active: 'upstream', variants: [] } });
    } finally {
      failing.mockRestore();
    }
    expect((await appsController.list()).data?.variants?.[APP_ID]).toEqual({ active: 'upstream', variants: [] });
  });

  it('refuses a folder with no platform declaration or only a phone interface before asking for consent', async () => {
    for (const platforms of [undefined, ['phone']]) {
      const source = writeBundle([]);
      const file = join(source, 'manifest.json');
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), platforms }));
      const result = await appsController.installFromFolder({ sourceDir: source, consent: { kind: 'return' } });
      expect(result.success).toBe(false);
      expect(result.error).toMatch(platforms ? /does not support desktop/ : /declare desktop, phone, or both/);
      expect(appsService().list().extensions).toEqual([]);
    }
  });

  it('refuses to activate an extension that is switched off, and lists it as off', async () => {
    await installViaController([]);
    expect((await appsController.activate({ extensionId: APP_ID })).success).toBe(true);
    const off = await appsController.setEnabled({ extensionId: APP_ID, enabled: false });
    expect(off.success, off.error).toBe(true);
    expect(off.data?.disabled).toEqual([APP_ID]);
    // Open surfaces are torn down at once, not on the next activate.
    expect(released).toContain(APP_ID);

    const result = await appsController.activate({ extensionId: APP_ID });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/switched off/);

    const listed = await appsController.list();
    expect(listed.data?.disabled).toEqual([APP_ID]);

    const on = await appsController.setEnabled({ extensionId: APP_ID, enabled: true });
    expect(on.data?.disabled).toEqual([]);
    expect((await appsController.activate({ extensionId: APP_ID })).success).toBe(true);
  });

  it('reports the committed install even when the window cannot refresh its pages', async () => {
    const seen: string[] = [];
    windowOverLink({ appPage: async (request) => {
      seen.push(request.kind);
      if (request.kind === 'installed') throw new Error('refresh failed');
      return null;
    } });
    try {
      const source = writeBundle([]);
      const inspected = await folderAsk(source);
      const result = await folderGiven(source, inspected.ask.manifestDigest);
      expect(seen).toContain('installed');
      expect(result).toMatchObject({ success: true, data: { outcome: 'confirmed' } });
      expect(appsService().isInstalled(APP_ID)).toBe(true);
    } finally {
      windowOverLink(null);
    }
  });

  it('coordinates the account lifecycle with the window owning the live partition', async () => {
    const { applyPageRequest } = await import('./app-window');
    const seen: string[] = [];
    windowOverLink({ appPage: async (request) => {
      seen.push(request.kind);
      if ('appId' in request) return applyPageRequest(request);
      return null;
    } });
    const args = { extensionId: APP_ID };
    try {
      await installViaController(['a.example.com']);
      await appsController.quit(args);
      expect((await appsController.activate(args)).success).toBe(true);
      expect((await appsController.list()).data?.quit).toEqual([]);
      expect(configured.at(-1)?.networkHosts).toEqual(['a.example.com']);
      expect((await appsController.setPermissionGranted({ ...args, permission: 'a.example.com', granted: false })).success).toBe(true);
      expect(configured.at(-1)?.networkHosts).toEqual([]);
      expect(reloaded).toContain(APP_ID);
      expect((await appsController.appData(args)).success).toBe(true);
      expect((await appsController.clearAppData(args)).success).toBe(true);
      expect((await appsController.setEnabled({ ...args, enabled: false })).success).toBe(true);
      expect(hardened.has(APP_ID)).toBe(false);
      expect((await appsController.uninstall(args)).success).toBe(true);
      // Besides the requests about one App: list refreshes, and which background pages the window should run.
      expect(seen.filter(kind => kind !== 'inventory' && kind !== 'backgrounds')).toEqual([
        'installed', 'activate', 'permissions', 'bytes', 'clear', 'disable', 'unbind', 'remove',
      ]);
    } finally {
      windowOverLink(null);
    }
  });

  it.each(['window_absent', 'account_not_shown'])('finishes account work with no matching window (%s)', async (code) => {
    const { applyPageRequest } = await import('./app-window');
    const args = { extensionId: APP_ID };
    const folder = join(userDataDir, APP_DATA_DIR_NAME, APP_ID);
    await installViaController(['a.example.com']);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'notes'), 'note');
    windowOverLink({ appPage: async () => { throw Object.assign(new Error('no matching window'), { code }); } });
    try {
      expect((await appsController.setPermissionGranted({ ...args, permission: 'a.example.com', granted: false })).success).toBe(true);
      expect((await appsController.setEnabled({ ...args, enabled: false })).success).toBe(true);
      expect((await appsController.setEnabled({ ...args, enabled: true })).success).toBe(true);
      expect(await appsController.appData(args)).toMatchObject({ success: true, data: { bytes: 4, storageUnavailable: true } });
      expect((await appsController.clearAppData(args)).success).toBe(false);
      expect(existsSync(folder)).toBe(true);
      expect((await appsController.activate(args)).success).toBe(false);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'later'), 'later');
      expect((await appsController.uninstall(args)).success).toBe(true);
      expect(existsSync(folder)).toBe(false);
      await installViaController([]);
      const requests: string[] = [];
      windowOverLink({ appPage: async (request) => {
        requests.push(request.kind);
        if ('appId' in request) return applyPageRequest(request);
        return null;
      } });
      expect((await appsController.activate(args)).success).toBe(true);
      expect(requests.filter(kind => kind !== 'inventory')).toEqual(['remove', 'activate']);
    } finally {
      windowOverLink(null);
    }
  });

  it('does not report success when the window cannot open or clear the partition', async () => {
    await installViaController([]);
    const args = { extensionId: APP_ID };
    await appsController.quit(args);
    windowOverLink({ appPage: async () => { throw new Error('Window gone'); } });
    try {
      expect(await appsController.activate(args)).toMatchObject({ success: false, error: 'Window gone' });
      expect((await appsController.list()).data?.quit).toEqual([APP_ID]);
      expect(await appsController.clearAppData(args)).toMatchObject({ success: false, error: 'Window gone' });
    } finally {
      windowOverLink(null);
    }
  });

  // #7050 左栏「退出」:启用不变,主进程记着它退出了;它的页再被要(任何一处 activate)就作废,并告诉每个窗口。
  it('quits an App until it is opened again, and says so each time it changes', async () => {
    await installViaController([]);
    const quitEvents = () => emitted.filter((event) => event.name === appsQuitChangedChannel.name).map((event) => event.data);
    emitted.length = 0;

    const quit = await appsController.quit({ extensionId: APP_ID });
    expect(quit.success, quit.error).toBe(true);
    expect(quit.data?.quit).toEqual([APP_ID]);
    expect(quitEvents()).toEqual([{ quit: [APP_ID] }]);
    const listed = await appsController.list();
    expect(listed.data?.quit).toEqual([APP_ID]);
    expect(listed.data?.disabled).toEqual([]);

    expect((await appsController.activate({ extensionId: APP_ID })).success).toBe(true);
    expect(quitEvents()).toEqual([{ quit: [APP_ID] }, { quit: [] }]);
    expect((await appsController.list()).data?.quit).toEqual([]);
    // Opened again while not quit: nothing changed, nothing said.
    await appsController.activate({ extensionId: APP_ID });
    expect(quitEvents()).toHaveLength(2);

    // Switched off, it is not running anyway: the quit goes with it, and on again it runs as anything on does.
    await appsController.quit({ extensionId: APP_ID });
    await appsController.setEnabled({ extensionId: APP_ID, enabled: false });
    expect((await appsController.list()).data?.quit).toEqual([]);
    await appsController.setEnabled({ extensionId: APP_ID, enabled: true });

    // An App that is not installed cannot be quit.
    expect((await appsController.quit({ extensionId: 'nope' })).success).toBe(false);
  });

  // L11 64: a window takes an uninstalled App's tabs back from the inventory event alone (no second, local withdrawal),
  // so the event must be out before the answer the Settings card awaits.
  it('an uninstall tells every window before it answers', async () => {
    await installViaController([]);
    emitted.length = 0;
    const toldBeforeAnswer = await appsController
      .uninstall({ extensionId: APP_ID })
      .then(() => emitted.filter((event) => event.name === appsInventoryChangedChannel.name).map((event) => event.data));
    expect(toldBeforeAnswer).toEqual([{ extensionId: APP_ID }]);
  });

  // The far-left rail's dock (统筹 10-01): this machine's pinned Apps, in order — one write of the whole list.
  it('clears what an App saved: it stops, its folder and storage empty, its settings stay, and it starts again when opened', async () => {
    await installViaController([], { name: 'settings', title: 'Settings', hostPage: 'settings' });
    const folder = join(userDataDir, APP_DATA_DIR_NAME, APP_ID);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'notes.json'), 'x'.repeat(100));
    expect((await appsController.appData({ extensionId: APP_ID })).data?.bytes).toBe(2148);
    vi.mocked(clearAppStorage).mockClear();

    const cleared = await appsController.clearAppData({ extensionId: APP_ID });
    expect(cleared.success, cleared.error).toBe(true);
    expect(clearAppStorage).toHaveBeenCalledWith(APP_ID);
    expect(existsSync(folder)).toBe(false);
    expect((await appsController.list()).data?.quit).toContain(APP_ID);
    // Not uninstalled: it opens again, and is no longer quit.
    expect((await appsController.openSettings({ extensionId: APP_ID })).success).toBe(true);
    expect((await appsController.list()).data?.quit).not.toContain(APP_ID);
  });

  it('nothing manages an App gugu ships from outside: not its pages, data, permissions or disclosure', async () => {
    const source = writeBundle([], { name: 'demo', title: 'Demo' }, ['notifications']);
    appsService().installFromDirectory(source, appsService().inspectDirectory(source).manifestDigest, 'preinstalled');
    vi.mocked(clearAppStorage).mockClear();
    try {
      for (const refused of [
        await appsController.setTabHidden({ extensionId: APP_ID, tab: 'demo', hidden: true }),
        await appsController.clearAppData({ extensionId: APP_ID }),
        await appsController.setPermissionGranted({ extensionId: APP_ID, permission: 'notifications', granted: false }),
        await appsController.setDisclosure({ extensionId: APP_ID, level: 'full' }),
      ]) {
        expect(refused.success).toBe(false);
        expect(refused.error).toContain('comes with gugu');
      }
      expect(clearAppStorage).not.toHaveBeenCalled();
    } finally {
      appsService().releasePreinstalled(APP_ID);
    }
  });

  it('keeps the dock in the order given, refuses what cannot open from the rail, and forgets an uninstalled App', async () => {
    await installViaController([]);
    // A first install of an App with a page of its own goes on the rail (owner 10-06「装之后应该自动 pin 吧」).
    expect((await appsController.list()).data?.dock).toEqual([APP_ID]);
    expect((await appsController.setDock({ ids: [] })).data?.dock).toEqual([]);
    const pinned = await appsController.setDock({ ids: [APP_ID, APP_ID] });
    expect(pinned.success, pinned.error).toBe(true);
    expect(pinned.data?.dock).toEqual([APP_ID]);
    expect((await appsController.list()).data?.dock).toEqual([APP_ID]);

    // Not installed here: refused, and the dock stays as it was.
    expect((await appsController.setDock({ ids: [APP_ID, 'ghost-app'] })).success).toBe(false);
    expect((await appsController.list()).data?.dock).toEqual([APP_ID]);

    // A reinstall arrives off the rail; one that only opens files has no page of its own to pin.
    await appsController.uninstall({ extensionId: APP_ID });
    await installViaController([], { name: 'demo', title: 'Demo', opensFiles: { session: ['.demo'] } });
    expect((await appsController.list()).data?.dock).toEqual([]);
    const refused = await appsController.setDock({ ids: [APP_ID] });
    expect(refused.success).toBe(false);
    expect(refused.error).toMatch(/only opens files/);
  });

  it('hands the session what is granted, not what the manifest declared', async () => {
    await installViaController(['a.example.com', 'b.example.com']);
    appsService().setPermissionGranted(APP_ID, 'a.example.com', false);

    const result = await appsController.activate({ extensionId: APP_ID });

    expect(result.success, result.error).toBe(true);
    // The declared list still has both; only what was granted may be enforced.
    expect(configured.at(-1)?.networkHosts).toEqual(['b.example.com']);
  });

  it.each([
    ['confined tools', EXTENSION_API_VERSION, [{ tools: 'tools.js' }], true],
    ['legacy tools', 27, [{ tools: 'tools.js' }], false],
    ['command program', EXTENSION_API_VERSION, [{ name: 'fixture', command: 'node' }], false],
    ['page only', EXTENSION_API_VERSION, [], false],
    ['mixed with confined tools', EXTENSION_API_VERSION, [{ tools: 'tools.js' }, { name: 'fixture', command: 'node' }], true],
  ] as const)('network withdrawal/regrant retires only an App with confined programs: %s', async (_kind, apiVersion, servers, shouldRetire) => {
    const source = writeBundle(['a.example.com'], undefined, servers.length ? ['agents:tools'] : undefined);
    const file = join(source, 'manifest.json');
    const manifest = JSON.parse(readFileSync(file, 'utf8'));
    manifest.apiVersion = apiVersion;
    if (servers.length) { manifest.contributes.mcpServers = servers; manifest.contributes.instructions = 'Fixture tools.'; }
    writeFileSync(file, JSON.stringify(manifest));
    writeFileSync(join(source, 'tools.js'), "export const fixture = { description: 'Fixture.', inputSchema: { type: 'object' }, run: async () => 'ok' }");
    const inspected = await folderAsk(source);
    const installed = await folderGiven(source, inspected.ask.manifestDigest);
    expect(installed.success, installed.error).toBe(true);
    const retire = vi.spyOn(appPrograms, 'revokeAppPrograms').mockResolvedValue();
    try {
      for (const granted of [false, true]) {
        retire.mockClear();
        const result = await appsController.setPermissionGranted({ extensionId: APP_ID, permission: 'a.example.com', granted });
        expect(result.success, result.error).toBe(true);
        expect(retire).toHaveBeenCalledTimes(shouldRetire ? 1 : 0);
        if (shouldRetire) expect(retire).toHaveBeenCalledWith(APP_ID);
        expect(configured.at(-1)?.networkHosts).toEqual(granted ? ['a.example.com'] : []);
      }
    } finally { retire.mockRestore(); }
  });

  it('reconfigures the live session the moment a host is taken back', async () => {
    await installViaController(['a.example.com']);
    await appsController.activate({ extensionId: APP_ID });
    expect(configured.at(-1)?.networkHosts).toEqual(['a.example.com']);

    const result = await appsController.setPermissionGranted({
      extensionId: APP_ID,
      permission: 'a.example.com',
      granted: false,
    });

    expect(result.success, result.error).toBe(true);
    // Not "next time it activates": the surface the user is looking at must stop
    // reaching that host now, which only happens if the session is reconfigured here.
    expect(configured.at(-1)?.networkHosts).toEqual([]);
    expect(result.data?.revoked).toEqual(['a.example.com']);
    // The filter binds at once, but the CSP was stamped when the document
    // loaded — an open surface would keep a header naming a host that is now
    // blocked, which is the disagreement this design exists to avoid.
    expect(reloaded, 'the open surface must be reloaded so its CSP agrees').toContain(
      APP_ID
    );
  });

  it('gives a host back the same way', async () => {
    await installViaController(['a.example.com']);
    appsService().setPermissionGranted(APP_ID, 'a.example.com', false);

    await appsController.setPermissionGranted({
      extensionId: APP_ID,
      permission: 'a.example.com',
      granted: true,
    });

    expect(configured.at(-1)?.networkHosts).toEqual(['a.example.com']);
  });

  it('rebinds an already-open surface when an upgrade narrows what it asks for', async () => {
    await installViaController(['a.example.com', 'b.example.com']);
    await appsController.activate({ extensionId: APP_ID });
    expect(configured.at(-1)?.networkHosts).toEqual(['a.example.com', 'b.example.com']);

    // The new bundle's files are served from the same directory immediately, so
    // waiting for the next activate would leave the tab the user is looking at
    // enforcing the previous version's list — the wrong direction for a version
    // that asks for *less*.
    await installViaController(['a.example.com']);

    expect(configured.at(-1)?.networkHosts).toEqual(['a.example.com']);
  });

  it('does not harden a session for an extension nobody has opened', async () => {
    await installViaController(['a.example.com']);
    // Installing is not activating: the attach gate admits configured
    // partitions, and configuring one for a surface that was never opened would
    // widen what may attach for no reason.
    expect(configured).toEqual([]);
  });

  it('reports what each installed extension has had taken back', async () => {
    await installViaController(['a.example.com', 'b.example.com']);
    appsService().setPermissionGranted(APP_ID, 'b.example.com', false);

    const result = await appsController.revoked();

    expect(result.success).toBe(true);
    expect(result.data).toEqual({ [APP_ID]: ['b.example.com'] });
  });

  it('asks nothing again for the same folder asking nothing new: the settings card installs it at the click', async () => {
    expect((await folderAsk(writeBundle(['a.example.com']))).asks).toBe(true);
    await installViaController(['a.example.com']);
    expect((await folderAsk(writeBundle(['a.example.com']))).asks).toBe(false);
  });

  it('never gives back a withdrawal on an install: kept while declared, gone once the version stops declaring it', async () => {
    await installViaController(['a.example.com', 'b.example.com']);
    appsService().setPermissionGranted(APP_ID, 'a.example.com', false);
    appsService().setPermissionGranted(APP_ID, 'b.example.com', false);

    // Asked or not, an install is no way to switch one back on: only the person does, in settings.
    await installViaController(['a.example.com', 'c.example.com']);
    expect(appsService().revokedPermissions(APP_ID)).toEqual(['a.example.com']);
    expect(appsService().grantedHosts(APP_ID)).toEqual(['c.example.com']);

    // Declaring it again after a version that did not is new, and asked about: nothing is left withdrawn.
    await installViaController(['c.example.com']);
    await installViaController(['a.example.com', 'c.example.com']);
    expect(appsService().revokedPermissions(APP_ID)).toEqual([]);
  });

  // 复核 10-15: a market App installs one way (installFromMarket); the generic install is a folder's, whatever the caller says —
  // else any folder could be put in as the market's (gugu's), and replaced by another market copy without asking.
  it('installs a folder as a folder: an origin passed in is not taken', async () => {
    const source = writeBundle(['a.example.com']);
    const inspected = await folderAsk(source);
    const installed = await appsController.installFromFolder({ sourceDir: source, consent: { kind: 'given', digest: inspected.ask.manifestDigest }, origin: 'market' } as never);
    expect(installed.success, installed.error).toBe(true);
    expect(appsService().origins()[APP_ID]).toBe('folder');
  });

  it('refuses to install a folder that changed after its permissions were shown', async () => {
    const source = writeBundle(['a.example.com']);
    const inspected = await folderAsk(source);
    writeFileSync(
      join(source, 'manifest.json'),
      JSON.stringify({
        id: APP_ID,
        name: 'Demo',
        version: '1.0.0',
        apiVersion: EXTENSION_API_VERSION, defaultLocale: 'en', platforms: ['desktop'],
        entry: 'index.html',
        permissions: { network: ['evil.example.com'] },
        contributes: { tabs: [{ name: 'demo', title: 'Demo' }] },
      })
    );

    const installed = await folderGiven(source, inspected.ask.manifestDigest);

    expect(installed.success).toBe(false);
    expect(installed.error).toMatch(/not the one the person agreed to/);
    expect(appsService().list().extensions).toEqual([]);
  });

  it('packs an installed extension to forward, and exports the same bytes to the file the person picked (#6646)', async () => {
    await installViaController([]);
    const packed = await appsController.packInstalled({ extensionId: APP_ID });
    expect(packed.success, packed.error).toBe(true);
    const { bytes, sha256, fileName, mimeType } = packed.data!;
    expect([fileName, mimeType]).toEqual(['demo-ext-1.0.0.guguext', 'application/vnd.gugu.extension+zip']);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(sha256);

    const target = join(mkdtempSync(join(tmpdir(), 'gugu-export-')), 'out.guguext');
    expect(await appsController.exportInstalled({ extensionId: APP_ID, path: target })).toEqual({ success: true });
    expect(createHash('sha256').update(readFileSync(target)).digest('hex')).toBe(sha256);
  });

  it('installs from the chat card without a second prompt when the package asks for nothing; the click is the consent', async () => {
    const sendInChat = async (id: string, network: string[]) => {
      const dir = join(mkdtempSync(join(tmpdir(), 'gugu-ext-card-')), id);
      mkdirSync(dir);
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
        id, name: id, version: '1.0.0', apiVersion: EXTENSION_API_VERSION, defaultLocale: 'en', platforms: ['desktop'], entry: 'index.html',
        permissions: { network }, contributes: { tabs: [{ name: 'main', title: id }] },
      }));
      writeFileSync(join(dir, 'index.html'), '<!doctype html>');
      const { bytes } = await packAppArchive(appsService(), dir);
      attachmentFixture.bytes = new Uint8Array(bytes);
      vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array(bytes))));
    };
    // The card by its message: its publisher the server's word on it (摩擦单 F66, #7290).
    const install = () => appsController.installAttachment({ messageId: 'm-card' });
    consentRequests.length = 0;
    try {
      await sendInChat('card-quiet', []);
      await expect(install()).resolves.toMatchObject({ success: true, data: { installed: true, id: 'card-quiet' } });
      expect(consentRequests).toEqual([]);
      // Asking for something still waits for the person.
      await sendInChat('card-asks', ['example.com']);
      await expect(install()).resolves.toMatchObject({ success: true, data: { installed: false, outcome: 'declined' } });
      expect(consentRequests.map((request) => request.manifest.id)).toEqual(['card-asks']);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

/**
 * 一个扩展可以贡献 1–8 个 tab —— 但在补上 per-tab entry 之前,每一个 tab 拿到的都是
 * `manifest.entry`,而 `getContext()` 又不说自己是哪一个贡献。也就是说「多个 tab」是
 * 一句声明得出、兑现不了的话:两个 tab 画同一页,分不开。
 */
describe('每个 tab 画自己那一页', () => {
  async function installTwoTabBundle(): Promise<void> {
    const dir = mkdtempSync(join(tmpdir(), 'gugu-ext-two-tab-'));
    const bundle = join(dir, 'bundle');
    mkdirSync(bundle);
    writeFileSync(
      join(bundle, 'manifest.json'),
      JSON.stringify({
        id: APP_ID,
        name: 'Demo',
        version: '1.0.0',
        apiVersion: EXTENSION_API_VERSION, defaultLocale: 'en', platforms: ['desktop'],
        entry: 'left.html',
        contributes: {
          tabs: [
            { name: 'left', title: 'Left', entry: 'left.html' },
            { name: 'right', title: 'Right', entry: 'right.html' },
          ],
        },
      })
    );
    writeFileSync(join(bundle, 'left.html'), '<!doctype html>');
    writeFileSync(join(bundle, 'right.html'), '<!doctype html>');
    const inspected = await folderAsk(bundle);
    const installed = await folderGiven(bundle, inspected.ask.manifestDigest);
    expect(installed.success, installed.error).toBe(true);
  }

  it('两个 tab 拿到两个不同的地址', async () => {
    await installTwoTabBundle();

    const left = await appsController.activate({
      extensionId: APP_ID,
      tabKind: `${APP_ID}.left`,
    });
    const right = await appsController.activate({
      extensionId: APP_ID,
      tabKind: `${APP_ID}.right`,
    });

    expect(left.data?.entryUrl).toMatch(/left\.html$/);
    expect(right.data?.entryUrl).toMatch(/right\.html$/);
    // 对照:两个地址相同的话,上面两条断言在旧行为下也能各自成立(左边恰好就是
    // manifest.entry),所以真正判假的是这一条。
    expect(right.data?.entryUrl).not.toBe(left.data?.entryUrl);
  });

  it('不说是哪个 tab 时,还是 manifest 自己的那一页', async () => {
    await installTwoTabBundle();

    const result = await appsController.activate({ extensionId: APP_ID });

    expect(result.data?.entryUrl).toMatch(/left\.html$/);
  });

  it('认不出的 tab 报错停,❌ 不回落到别人的页', async () => {
    // 回落看上去更「稳」,实则是把一个拼错的 kind 变成一次静默的张冠李戴 —— 用户看到
    // 的是另一个 tab 的内容,而没有任何地方说出过错。
    await installTwoTabBundle();

    const result = await appsController.activate({
      extensionId: APP_ID,
      tabKind: `${APP_ID}.middle`,
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/is not a tab of extension/);
  });
});

// owner 10-17: 日历、雷达 declare their App's icon and none on their tab — the 「+」 menu, the workspace panel and the tab
// drew the generic mark beside them. A tab without an icon of its own is drawn with its App's; its own still wins.
// (Control: the parent commit, where `icons` had no entry for the first tab.)
describe('a tab\'s icon: its own, else its App\'s (owner 10-17)', () => {
  it('a tab naming no icon gets the App\'s, at the tab\'s size; a tab naming one keeps its own', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gugu-ext-controller-tabicon-'));
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
      id: APP_ID, name: 'Demo', version: '1.0.0', apiVersion: EXTENSION_API_VERSION, defaultLocale: 'en', platforms: ['desktop'], entry: 'index.html', icon: 'app.png',
      contributes: { tabs: [{ name: 'plain', title: 'Plain' }, { name: 'own', title: 'Own', icon: 'tab.png' }] },
    }));
    for (const file of ['index.html', 'app.png', 'tab.png']) writeFileSync(join(dir, file), file);
    const inspected = await folderAsk(dir);
    expect((await folderGiven(dir, inspected.ask.manifestDigest)).success).toBe(true);
    const listed = (await appsController.list()).data!;
    expect(listed.icons).toEqual({ [`${APP_ID}.plain`]: 'png:app.png@32', [`${APP_ID}.own`]: 'png:tab.png@32' });
    expect(listed.appIcons[APP_ID]).toMatch(/^png:app\.png@/);
  });
});

describe('agent tools up front or on demand (W-08)', () => {
  const TOOLS_ID = 'tools-ext';

  async function installToolsBundle(): Promise<void> {
    const dir = mkdtempSync(join(tmpdir(), 'gugu-ext-controller-tools-'));
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
      id: TOOLS_ID, name: 'Tools', version: '1.0.0', apiVersion: EXTENSION_API_VERSION, defaultLocale: 'en', platforms: ['desktop'], entry: 'index.html',
      permissions: { capabilities: ['agents:tools'] },
      contributes: { tabs: [{ name: 'main', title: 'Tools' }], mcpServers: [{ name: 'rows', command: 'node', args: ['server.mjs'] }], instructions: 'Test tools.' },
    }));
    writeFileSync(join(dir, 'index.html'), '<!doctype html>');
    writeFileSync(join(dir, 'server.mjs'), '');
    const inspected = await folderAsk(dir);
    const installed = await folderGiven(dir, inspected.ask.manifestDigest);
    expect(installed.success, installed.error).toBe(true);
  }

  it('lists only tool-giving extensions, progressive by default', async () => {
    await installViaController([]);
    await installToolsBundle();

    const listed = await appsController.list();
    expect(listed.data?.disclosure).toEqual({ [TOOLS_ID]: 'progressive' });
  });

  it('switches to full and back, and refuses an extension that is not installed', async () => {
    await installToolsBundle();

    const full = await appsController.setDisclosure({ extensionId: TOOLS_ID, level: 'full' });
    expect(full.success, full.error).toBe(true);
    expect(full.data?.level).toBe('full');
    expect((await appsController.list()).data?.disclosure[TOOLS_ID]).toBe('full');

    const back = await appsController.setDisclosure({ extensionId: TOOLS_ID, level: 'progressive' });
    expect(back.data?.level).toBe('progressive');
    expect((await appsController.list()).data?.disclosure[TOOLS_ID]).toBe('progressive');

    const missing = await appsController.setDisclosure({ extensionId: 'not-installed', level: 'full' });
    expect(missing.success).toBe(false);
  });
});

describe('who works a page the window draws (owner 10-14)', () => {
  it('is the person, whatever the renderer sends: only main binds a page for an agent', async () => {
    await installViaController([], undefined, ['files:read']);
    await appsController.activate({ extensionId: APP_ID });
    const forged = { operator: { kind: 'agent', id: 'user:forged' } } as object;
    const bound = await appsController.bindSurface({ webContentsId: surface.id, extensionId: APP_ID, workspace: sessionWorkspace('task-1'), tabId: 'tab-1', tabKind: `${APP_ID}.demo`, ...forged });
    expect(bound.success, bound.error).toBe(true);
    // What getContext().operator answers is the binding's (extension-bridge-relay.test reads it through the bridge).
    expect(appSurfaceBindingForTests(surface.id)?.operator).toEqual({ kind: 'person' });
  });
});

describe('卸载时 tab 还开着(#6656)', () => {
  it('main 当场解绑、停掉它的监听,并告诉窗口撤下 tab(退回占位)', async () => {
    await installViaController([], undefined, ['files:read']);
    await appsController.activate({ extensionId: APP_ID });
    const watching = Promise.withResolvers<void>();
    watchStarted = watching.resolve;
    const bound = await appsController.bindSurface({
      webContentsId: surface.id,
      extensionId: APP_ID,
      workspace: sessionWorkspace('task-1'),
      tabId: 'tab-1',
      tabKind: `${APP_ID}.demo`,
    });
    expect(bound.success, bound.error).toBe(true);
    // The page asks to hear its session's working copy (`files.onChanged({ session }, fn)`): that watch is what uninstall stops.
    registerAppBridge();
    const asked = (await bridgeHandlers.get(EXTENSION_BRIDGE_CHANNEL)!(
      { sender: { id: surface.id, session: surface.session } },
      { method: 'filesWatch', args: { watchId: 'working-copy', place: { workspace: 'session:task-1' }, on: true } },
    )) as { ok: boolean };
    expect(asked).toMatchObject({ ok: true });
    await watching.promise;
    watchStarted = undefined;
    unwatched = 0;
    emitted.length = 0;

    const result = await appsController.uninstall({ extensionId: APP_ID });

    expect(result.success, result.error).toBe(true);
    // 修复前:绑定和监听都还在,下一次文件变化去问 service,抛 `App not installed`,主进程退出。
    expect(appSurfaceBindingForTests(surface.id)).toBeUndefined();
    expect(unwatched).toBe(1);
    expect(() => fileChange?.({ kind: 'resync' })).not.toThrow();
    expect(emitted).toContainEqual({
      name: 'extensions.inventory.changed',
      data: { extensionId: APP_ID },
    });
  });
});

// #6950: the detail dialog asked only the market for a README, so an App installed from a folder always read
// "the author did not write a README" with README.md sitting in its folder.
describe('what the market has to say about the Apps here (marketUpdates)', () => {
  it('asks about each App installed here but a preinstalled one — gugu updates those itself, and the market could not replace one', async () => {
    const source = writeBundle([]);
    appsService().installFromDirectory(source, appsService().inspectDirectory(source).manifestDigest, 'preinstalled');
    const updatesFor = vi.spyOn(cloudAppMarket(), 'updatesFor').mockResolvedValue({ checkedAt: '2026-10-16T00:00:00.000Z', updates: {}, yanked: {}, deprecated: {} });
    try {
      expect((await appsController.marketUpdates()).success).toBe(true);
      expect(updatesFor).toHaveBeenLastCalledWith([]);
      // Control: once it is the person's (a build that no longer ships it released it), the market is asked about it.
      appsService().releasePreinstalled(APP_ID);
      await appsController.marketUpdates();
      expect(updatesFor).toHaveBeenLastCalledWith([{ id: APP_ID, version: '1.0.0', fromMarket: true }]);
    } finally {
      updatesFor.mockRestore();
      // The next case's cleanup uninstalls what is here, and a preinstalled App cannot be uninstalled.
      if (appsService().origins()[APP_ID] === 'preinstalled') appsService().releasePreinstalled(APP_ID);
    }
  });
});

// 精选卡的首帧占位图:页面经 marketRead 读下载站上那张图的字节(形状同手机壳的 GuguAppStore.marketRead)。只读 `media/`,有硬上限。
describe('marketRead: one file under the market media, for the featured card placeholder', () => {
  it('answers base64, never asks for more than the cap, and refuses anything outside media/', async () => {
    const media = vi.spyOn(cloudAppMarket(), 'media');
    media.mockResolvedValueOnce(new Uint8Array([1, 2]));
    expect(await appsController.marketRead({ path: 'media/pomo/shot.png', maxBytes: 10 ** 9 })).toEqual({ success: true, data: { base64: 'AQI=' } });
    expect(media).toHaveBeenLastCalledWith('media/pomo/shot.png', 2 * 1024 * 1024);
    media.mockRestore();
    for (const path of ['index.json', 'bundles/pomo/1.0.0.zip', 'media/../index.json', '/media/pomo/shot.png', 'https://elsewhere.example/media/a.png']) {
      expect((await appsController.marketRead({ path })).success, path).toBe(false);
    }
  });
});

describe('the product page listing', () => {
  it('is the market’s store listing of that version, even for the installed one; a folder App has none to read', async () => {
    const source = writeBundle([]);
    writeFileSync(join(source, 'README.md'), '# Demo\n\nnever shown in gugu\n');
    const inspected = await folderAsk(source);
    expect((await folderGiven(source, inspected.ask.manifestDigest)).success).toBe(true);
    const listing = { about: { en: 'Demo does one thing.' }, screenshots: ['https://download.example/market/media/a.png'] };
    const market = vi.spyOn(cloudAppMarket(), 'listing').mockResolvedValue(listing);
    expect(await appsController.marketListing({ extensionId: APP_ID, version: '1.0.0' })).toEqual({ success: true, data: listing });
    expect(market).toHaveBeenCalledWith(APP_ID, '1.0.0');
    market.mockRestore();
  });

  it('says why when the market has none, and reads nothing else instead', async () => {
    await installViaController([]);
    const market = vi.spyOn(cloudAppMarket(), 'listing').mockRejectedValue(new Error('demo-ext@1.0.0 has no store listing in the market'));
    expect(await appsController.marketListing({ extensionId: APP_ID, version: '1.0.0' })).toEqual({
      success: false,
      error: 'demo-ext@1.0.0 has no store listing in the market',
    });
    market.mockRestore();
  });
});

describe('Browser Use retirement at startup', () => {
  const id = 'browser-use';
  const source = { repo: 'GUYI-AI/gugu-apps', path: 'sources/browser-use/app', commit: 'a'.repeat(40) };
  const output = join(userDataDir, APP_DATA_DIR_NAME, id, 'sessions', 'one');

  function install(origin: 'market' | 'folder' | 'attachment', record?: typeof source) {
    const bundle = writeBundle([]);
    const file = join(bundle, 'manifest.json');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), id }));
    const service = appsService();
    service.installFromDirectory(bundle, service.inspectDirectory(bundle).manifestDigest, origin, undefined, undefined, record);
    service.setEnabled(id, false);
  }

  it.each([source.repo, 'shuxueshuxue/gugu-apps'])('removes the disabled %s copy once through normal uninstall', async (repo) => {
    install('market', { ...source, repo });
    mkdirSync(output, { recursive: true });
    await retireBrowserUse();
    await retireBrowserUse();
    expect(appsService().isInstalled(id)).toBe(false);
    expect(appsService().disabledIds()).not.toContain(id);
    expect(appsService().marketSource(id)).toBeNull();
    expect(existsSync(output)).toBe(false);
  });

  it.each([
    ['folder', undefined], ['attachment', undefined], ['market', undefined],
    ['market', { ...source, repo: 'other/gugu-apps' }], ['market', { ...source, path: '.' }],
    ['market', { ...source, commit: '' }],
  ] as const)('keeps %s with source %j', async (origin, record) => {
    install(origin, record);
    await retireBrowserUse();
    expect(appsService().isInstalled(id)).toBe(true);
  });

  it('keeps inactive forks even with upstream selected', async () => {
    install('market', source);
    const fork = { ...source, name: 'mine', base: '1.0.0', dir: null, sha256: '', bytes: 0 };
    writeFileSync(join(appsRoot(), '.variants.json'), JSON.stringify({ [id]: { active: 'upstream', variants: [fork] } }));
    await retireBrowserUse();
    expect(appsService().variants(id).variants).toEqual([fork]);
  });

  it('leaves saved session files for manual review', async () => {
    install('market', source);
    mkdirSync(output, { recursive: true });
    writeFileSync(join(output, 'capture.png'), 'saved');
    await retireBrowserUse();
    expect(appsService().isInstalled(id)).toBe(true);
    expect(readFileSync(join(output, 'capture.png'), 'utf8')).toBe('saved');
  });

  it('restores market provenance when a locked bundle cannot move and retries next start', async () => {
    install('market', source);
    appsService().setDock([id]);
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
    vi.mocked(renameSync).mockImplementation((from, to) => {
      if (from === join(appsRoot(), id)) throw new Error('bundle busy');
      fs.renameSync(from, to);
    });
    try {
      await expect(retireBrowserUse()).rejects.toThrow('bundle busy');
      expect(appsService().isInstalled(id)).toBe(true);
      expect(appsService().disabledIds()).toContain(id);
      expect(appsService().origins()[id]).toBe('market');
      expect(appsService().marketSource(id)).toEqual(source);
      expect(appsService().dock()).toContain(id);
    } finally {
      vi.mocked(renameSync).mockReset();
    }
    await retireBrowserUse();
    expect(appsService().isInstalled(id)).toBe(false);
  });

  it('finishes removing an App whose records could not all be written', async () => {
    install('market', source);
    const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
    vi.mocked(renameSync).mockImplementation((from, to) => {
      if (String(to).endsWith('.disabled-extensions.json')) throw new Error('disk full');
      fs.renameSync(from, to);
    });
    emitted.length = 0;
    try {
      await expect(retireBrowserUse()).rejects.toThrow('disk full');
    } finally {
      vi.mocked(renameSync).mockReset();
    }
    expect(appsService().isInstalled(id)).toBe(false);
    expect(emitted).toContainEqual({ name: appsInventoryChangedChannel.name, data: { extensionId: id } });
  });

  it('reports corrupt metadata and retries after repair', async () => {
    install('market', source);
    const disabled = join(appsRoot(), '.disabled-extensions.json');
    const before = readFileSync(disabled);
    writeFileSync(disabled, '{}');
    try {
      await expect(retireBrowserUse()).rejects.toThrow('not a list');
      expect(appsService().isInstalled(id)).toBe(true);
      expect(appsService().origins()[id]).toBe('market');
      expect(appsService().marketSource(id)).toEqual(source);
    } finally {
      writeFileSync(disabled, before);
    }
    await retireBrowserUse();
    expect(appsService().isInstalled(id)).toBe(false);
  });
});
