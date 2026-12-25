import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { EventEmitter } from 'node:events';

const f = vi.hoisted(() => ({
  banners: [] as (EventEmitter & { options: unknown })[],
  settings: vi.fn(), gate: vi.fn(), focus: vi.fn(), act: vi.fn(), reveal: vi.fn(), file: vi.fn(),
  page: vi.fn(), background: vi.fn(), context: vi.fn(), lookup: vi.fn(), warn: vi.fn(),
  service: { get: vi.fn(), isEnabled: vi.fn(), hasCapability: vi.fn() },
}));
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  return { Notification: class extends EventEmitter {
    constructor(readonly options: unknown) { super(); f.banners.push(this); }
    show() {}
    close() { this.emit('close'); }
  } };
});
vi.mock('./apps-root', () => ({ appsService: () => f.service }));
vi.mock('./app-surface-events', () => ({ deliverToApp: f.page }));
vi.mock('./app-bridge-relay', () => ({ actInWindow: f.act }));
vi.mock('./app-agent-context', () => ({ agentSessionContext: f.context }));
vi.mock('./app-files', () => ({ chatOfItem: f.lookup }));
vi.mock('../agent-hooks/system-notifications', () => ({ systemNotificationsUsable: f.gate }));
vi.mock('../session-extension-services', () => ({
  log: { info: vi.fn(), warn: f.warn }, sessionHostLocale: () => 'en',
  notificationPreferences: async () => ({ notificationSettings: f.settings }),
  notificationFocus: async () => f.focus, appSessionPane: async () => ({ revealAppTabInSession: f.reveal }),
  sessionActions: async () => ({ openSessionFileForApp: f.file }),
}));

const chat = '12345678-1234-4321-8123-123456789abc';
const app = 'reminders';
const event = { type: 'notificationClicked', tag: 'due', data: { number: 3 } };
beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('GUGU_SERVER_MODE', '');
  f.banners.length = 0;
  f.service.get.mockReturnValue({ manifest: { name: '提醒', defaultLocale: 'zh', localized: { en: { name: 'Reminders' } }, contributes: { tabs: [{ name: 'main' }] } } });
  f.service.isEnabled.mockReturnValue(true);
  f.service.hasCapability.mockReturnValue(true);
  f.settings.mockResolvedValue({ enabled: true, sound: false });
  f.context.mockResolvedValue({ projectId: 'p' });
  f.lookup.mockResolvedValue(chat);
  f.gate.mockResolvedValue(true);
});
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

async function setup() {
  const { showAppNotification } = await import('./app-notifications');
  const notify = (open?: unknown) => showAppNotification({ extensionId: app, request: { title: ' Due ', body: 'Now', tag: 'due', data: event.data, open } }, f.background);
  async function shown(open?: unknown) {
    const index = f.banners.length;
    const result = notify(open);
    await vi.waitFor(() => expect(f.banners[index]).toBeDefined());
    const native = f.banners[index]!;
    native.emit('show');
    await expect(result).resolves.toEqual({ shown: true });
    return native;
  }
  return { notify, shown };
}

it('waits for the OS, then focuses and delivers one click to the App where it opened', async () => {
  const { notify } = await setup();
  const result = notify({ chat });
  await vi.waitFor(() => expect(f.banners).toHaveLength(1));
  expect(f.banners[0]!.options).toEqual({ title: 'Reminders: Due', body: 'Now', silent: true });
  f.banners[0]!.emit('show');
  f.banners[0]!.emit('click');
  await expect(result).resolves.toEqual({ shown: true });
  await vi.waitFor(() => expect(f.background).toHaveBeenCalledExactlyOnceWith(app, event, { chat }));
  expect(f.act).toHaveBeenCalledExactlyOnceWith({ kind: 'openApp', chatId: chat, extensionId: app });
  expect(f.focus).toHaveBeenCalledOnce();
});

it('refuses disabled, ungranted or invalid calls before showing anything, and needs a system notification service', async () => {
  const { notify } = await setup();
  f.settings.mockResolvedValueOnce({ enabled: false, sound: false });
  await expect(notify()).rejects.toThrow(/turned off/);
  f.service.hasCapability.mockReturnValueOnce(false);
  await expect(notify()).rejects.toThrow(/cannot post/);
  await expect(notify({ session: 's', tab: 'other' })).rejects.toThrow(/no tab/);
  f.context.mockResolvedValueOnce(null);
  await expect(notify({ session: 's' })).rejects.toThrow(/No session/);
  await expect(notify({ file: { id: 'f', chat: '12345678-1234-4321-8123-123456789abd' } })).rejects.toThrow(/does not belong/);
  expect(f.gate).not.toHaveBeenCalled();
  f.gate.mockResolvedValueOnce(false);
  await expect(notify()).rejects.toThrow(/no system notification service/);
  expect(f.banners).toHaveLength(0);
});

it('refuses on a server, which has no window', async () => {
  vi.stubEnv('GUGU_SERVER_MODE', '1');
  const { notify } = await setup();
  await expect(notify()).rejects.toThrow(/No window/);
  expect(f.banners).toHaveLength(0);
});

it('reports an OS refusal instead of returning a show receipt', async () => {
  const { notify } = await setup();
  const refused = expect(notify()).rejects.toThrow(/does not allow/);
  await vi.waitFor(() => expect(f.banners).toHaveLength(1));
  f.banners[0]!.emit('failed', {}, 'UNErrorDomain 1');
  await refused;
});

it('opens the session file and sends the click to the background alone', async () => {
  const { shown } = await setup();
  (await shown({ file: { workspace: 'session:s', id: 'report.md' } })).emit('click');
  await vi.waitFor(() => expect(f.background).toHaveBeenCalledExactlyOnceWith(app, event, null));
  expect(f.file).toHaveBeenCalledWith({ sessionId: 's', projectId: 'p', path: 'report.md', ask: false });
  expect(f.page).not.toHaveBeenCalled();
});

it('replaces a tag and ignores a click on the old banner', async () => {
  const { shown } = await setup();
  const old = await shown();
  const fresh = await shown();
  old.emit('click');
  fresh.emit('click');
  await vi.waitFor(() => expect(f.background).toHaveBeenCalledExactlyOnceWith(app, event, 'own'));
  expect(f.act).toHaveBeenCalledExactlyOnceWith({ kind: 'openApp', extensionId: app });
  expect(f.focus).toHaveBeenCalledOnce();
});
