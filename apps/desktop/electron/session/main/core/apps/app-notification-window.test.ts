import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { windowOverLink } from '../../../../../../../tests/support/windowOverLink';
import type { EventEmitter } from 'node:events';

const f = vi.hoisted(() => ({
  selection: null as { accountId: string } | null,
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
    close() { this.emit('close', {}); }
  } };
});
vi.mock('./apps-root', () => ({ windowAppSelection: () => f.selection, appsService: () => f.service }));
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
  vi.stubEnv('GUGU_SERVER_MODE', '1');
  vi.stubEnv('GUGU_DEVICE_KIND', 'server');
  f.selection = { accountId: 'a' };
  f.banners.length = 0;
  f.service.get.mockReturnValue({ manifest: { name: '提醒', defaultLocale: 'zh', localized: { en: { name: 'Reminders' } }, contributes: { tabs: [{ name: 'main' }] } } });
  f.service.isEnabled.mockReturnValue(true);
  f.service.hasCapability.mockReturnValue(true);
  f.settings.mockResolvedValue({ enabled: true, sound: false });
  f.context.mockResolvedValue({ projectId: 'p' });
  f.lookup.mockResolvedValue(chat);
  f.gate.mockResolvedValue(true);
});
afterEach(() => { windowOverLink(null); vi.unstubAllEnvs(); vi.resetAllMocks(); });

async function setup(remote = true) {
  windowOverLink(null);
  const { showAppNotification } = await import('./app-notifications');
  const { answerNotificationWindow } = await import('./app-notification-window');
  const calls = await import('../../../../foundation/server/window-calls');
  const setWindow = (appNotification: (input: unknown) => unknown) => windowOverLink({ appNotification }, calls);
  const call = vi.fn((input: unknown) => answerNotificationWindow(JSON.parse(JSON.stringify(input)), 'a'));
  if (remote) setWindow(call);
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
  return { notify, shown, call, answerNotificationWindow, setWindow };
}

it('waits for the OS, then focuses and delivers one click to the opened page and the account background', async () => {
  const { notify, call } = await setup();
  const result = notify({ chat });
  await vi.waitFor(() => expect(f.banners).toHaveLength(1));
  expect(f.banners[0]!.options).toEqual({ title: 'Reminders: Due', body: 'Now', silent: true });
  expect(call).toHaveBeenCalledTimes(1);
  f.banners[0]!.emit('show');
  f.banners[0]!.emit('click');
  await expect(result).resolves.toEqual({ shown: true });
  await vi.waitFor(() => expect(f.background).toHaveBeenCalledExactlyOnceWith(app, event, null));
  expect(f.act).toHaveBeenCalledExactlyOnceWith({ kind: 'openApp', chatId: chat, extensionId: app });
  expect(f.page).toHaveBeenCalledExactlyOnceWith(app, event, { chat });
  expect(f.focus).toHaveBeenCalledOnce();
});

it('refuses a missing link, unknown replies and the wrong account', async () => {
  const { notify, answerNotificationWindow, setWindow } = await setup(false);
  await expect(notify()).rejects.toThrow(/No window/);
  await expect(answerNotificationWindow({}, 'b')).rejects.toThrow(/not showing/);
  await expect(answerNotificationWindow({ kind: 'clicked', id: 'unknown' }, 'a')).rejects.toThrow(/Unknown/);
  const banner = { appId: app, title: 'Due', body: 'Now', silent: true, target: { kind: 'own' }, event };
  for (const wrong of [{ appId: '../reminders' }, { title: '' }, { target: { kind: 'chat' } }, { event: { type: 'link' } }]) {
    await expect(answerNotificationWindow({ kind: 'show', banner: { ...banner, ...wrong } }, 'a')).rejects.toThrow();
  }
  setWindow(async () => ({}));
  await expect(notify()).rejects.toThrow();
  expect(f.banners).toHaveLength(0);
});

it('refuses disabled, ungranted or invalid calls before asking the window, and respects the window gate', async () => {
  const { notify, call } = await setup();
  f.settings.mockResolvedValueOnce({ enabled: false, sound: false });
  await expect(notify()).rejects.toThrow(/turned off/);
  f.service.hasCapability.mockReturnValueOnce(false);
  await expect(notify()).rejects.toThrow(/cannot post/);
  await expect(notify({ session: 's', tab: 'other' })).rejects.toThrow(/no tab/);
  f.context.mockResolvedValueOnce(null);
  await expect(notify({ session: 's' })).rejects.toThrow(/No session/);
  await expect(notify({ file: { id: 'f', chat: '12345678-1234-4321-8123-123456789abd' } })).rejects.toThrow(/does not belong/);
  expect(call).not.toHaveBeenCalled();
  f.gate.mockResolvedValueOnce(false);
  await expect(notify()).rejects.toThrow(/no system notification service/);
  expect(f.banners).toHaveLength(0);
});

it('reports an OS refusal instead of returning a show receipt', async () => {
  const { notify } = await setup();
  const refused = expect(notify()).rejects.toThrow(/does not allow/);
  await vi.waitFor(() => expect(f.banners).toHaveLength(1));
  f.banners[0]!.emit('failed', {}, 'UNErrorDomain 1');
  await refused;
});

it('discards a late click even after returning to the same account', async () => {
  const { shown } = await setup();
  const old = await shown();
  f.selection = { accountId: 'b' };
  f.selection = { accountId: 'a' };
  old.emit('click');
  await new Promise(resolve => setImmediate(resolve));
  expect(f.focus).not.toHaveBeenCalled();
  expect(f.act).not.toHaveBeenCalled();
  expect(f.page).not.toHaveBeenCalled();
  expect(f.background).not.toHaveBeenCalled();
});

it('drops delivery when the account changes during navigation', async () => {
  const { shown } = await setup();
  const opening = Promise.withResolvers<void>();
  f.reveal.mockReturnValueOnce(opening.promise);
  (await shown({ session: 's' })).emit('click');
  await vi.waitFor(() => expect(f.reveal).toHaveBeenCalledWith({ sessionId: 's', projectId: 'p', tabKind: 'reminders.main' }));
  f.selection = { accountId: 'b' };
  opening.resolve();
  await new Promise(resolve => setImmediate(resolve));
  expect(f.background).not.toHaveBeenCalled();
  expect(f.page).not.toHaveBeenCalled();
});

it('opens the session file and sends the click to the background alone', async () => {
  const { shown } = await setup();
  (await shown({ file: { workspace: 'session:s', id: 'report.md' } })).emit('click');
  await vi.waitFor(() => expect(f.background).toHaveBeenCalledExactlyOnceWith(app, event, null));
  expect(f.file).toHaveBeenCalledWith({ sessionId: 's', projectId: 'p', path: 'report.md', ask: false });
  expect(f.page).not.toHaveBeenCalled();
});

it('keeps a single process local, replaces a tag and ignores a click on the old banner', async () => {
  vi.stubEnv('GUGU_SERVER_MODE', '0');
  vi.stubEnv('GUGU_ACCOUNT_PROCESS_MODE', '0');
  f.selection = null;
  const { shown, call } = await setup(false);
  const old = await shown();
  const fresh = await shown();
  old.emit('click');
  fresh.emit('click');
  await vi.waitFor(() => expect(f.background).toHaveBeenCalledExactlyOnceWith(app, event, 'own'));
  expect(f.act).toHaveBeenCalledExactlyOnceWith({ kind: 'openApp', extensionId: app });
  expect(f.focus).toHaveBeenCalledOnce();
  expect(call).not.toHaveBeenCalled();
});

const waiting = { title: 'Codex — Fix it', body: 'Your agent needs your approval', silent: false };
async function agentSetup(remote = true) {
  const { setWindow } = await setup(false);
  const { agentBannerClicked, answerNotificationWindow } = await import('./app-notification-window');
  const call = vi.fn((input: unknown) => answerNotificationWindow(JSON.parse(JSON.stringify(input)), 'a'));
  if (remote) setWindow(call);
  return { agentBannerClicked, call };
}

it.each([true, false])('shows a waiting agent once with the same words and tells its click (own process: %s)', async (remote) => {
  if (!remote) vi.stubEnv('GUGU_SERVER_MODE', '0');
  const { agentBannerClicked, call } = await agentSetup(remote);
  const clicked = agentBannerClicked(waiting);
  await vi.waitFor(() => expect(f.banners).toHaveLength(1));
  expect(f.banners[0]!.options).toEqual(waiting);
  expect(f.focus).not.toHaveBeenCalled();
  f.banners[0]!.emit('click');
  await expect(clicked).resolves.toBe(true);
  expect(f.focus).toHaveBeenCalledOnce();
  expect(f.banners).toHaveLength(1);
  expect(call).toHaveBeenCalledTimes(remote ? 2 : 0);
});

it('a waiting agent is not brought up by a click after the account changed, nor by closing its banner', async () => {
  const { agentBannerClicked } = await agentSetup();
  const late = agentBannerClicked(waiting);
  await vi.waitFor(() => expect(f.banners).toHaveLength(1));
  await new Promise(resolve => setImmediate(resolve));
  f.selection = { accountId: 'b' };
  f.banners[0]!.emit('click');
  await expect(late).resolves.toBe(false);
  await expect(agentBannerClicked(waiting)).rejects.toThrow(/not showing/);
  f.selection = { accountId: 'a' };
  const closed = agentBannerClicked(waiting);
  await vi.waitFor(() => expect(f.banners).toHaveLength(2));
  f.banners[1]!.emit('close', { reason: 'userCanceled' });
  await expect(closed).resolves.toBe(false);
  expect(f.focus).not.toHaveBeenCalled();
});

it.each(['agent', 'App'])('still opens what an %s banner names when it is clicked in the notification list, after it timed out', async (kind) => {
  const { shown } = await setup();
  const { agentBannerClicked } = await import('./app-notification-window');
  const clicked = kind === 'agent' ? agentBannerClicked(waiting) : null;
  if (!clicked) await shown({ chat });
  await vi.waitFor(() => expect(f.banners).toHaveLength(1));
  f.banners[0]!.emit('close', { reason: 'timedOut' });
  await new Promise(resolve => setImmediate(resolve));
  f.banners[0]!.emit('click');
  if (clicked) await expect(clicked).resolves.toBe(true);
  else await vi.waitFor(() => expect(f.background).toHaveBeenCalledExactlyOnceWith(app, event, null));
  expect(f.focus).toHaveBeenCalledOnce();
});

it('ends every banner still waiting when another account is shown', async () => {
  const { agentBannerClicked } = await agentSetup();
  const { endBanners } = await import('./app-notifications');
  const clicked = [agentBannerClicked(waiting), agentBannerClicked(waiting)];
  await vi.waitFor(() => expect(f.banners).toHaveLength(2));
  for (const banner of f.banners) banner.emit('close', { reason: 'timedOut' });
  endBanners();
  await expect(Promise.all(clicked)).resolves.toEqual([false, false]);
});

it('keeps the latest hundred banners and lets the older ones go', async () => {
  const { agentBannerClicked } = await agentSetup();
  const ended: number[] = [];
  const clicked = Array.from({ length: 101 }, (_, index) => agentBannerClicked(waiting).then((pressed) => { if (!pressed) ended.push(index); return pressed; }));
  await vi.waitFor(() => expect(f.banners).toHaveLength(101));
  await vi.waitFor(() => expect(ended).toEqual([0]));
  f.banners[1]!.emit('click');
  await expect(clicked[1]).resolves.toBe(true);
  void Promise.allSettled(clicked); // The rest wait until this test's window goes.
});

it('says why a waiting agent could not be shown, and shows nothing on a Gugu server', async () => {
  const { agentBannerClicked } = await agentSetup();
  f.gate.mockResolvedValueOnce(false);
  await expect(agentBannerClicked(waiting)).rejects.toThrow(/no system notification service/);
  const refused = agentBannerClicked(waiting);
  await vi.waitFor(() => expect(f.banners).toHaveLength(1));
  f.banners[0]!.emit('failed', {}, 'UNErrorDomain 1');
  await expect(refused).resolves.toBe(false);
  expect(f.warn).toHaveBeenCalledWith(expect.stringMatching(/refused agent banner/), expect.anything());
  vi.resetModules();
  const server = await agentSetup(false);
  await expect(server.agentBannerClicked(waiting)).resolves.toBe(false);
  expect(f.banners).toHaveLength(1);
});
