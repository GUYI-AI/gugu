import { Notification } from 'electron';
import { fileRefOf, isWorkspace, workspaceSession, type AppFileRef } from '@shared/extensions/app-runtime-protocol';
import type { deliverToApp } from './app-surface-events';
import type { NotificationTarget } from './app-notification-window';
import { log, notificationPreferences, sessionActions, sessionHostLocale } from '../session-extension-services';
import { localizedManifestText } from '@shared/extensions/catalog';
import type { ExtensionManifest } from '@shared/extensions/manifest';

/** A file a banner's click opens: a chat's, or a session's working copy's (a project's has no place a banner opens it). */
type BannerFile = AppFileRef & { id: string };

const APP_NOTIFICATIONS_PER_MINUTE = 10;
const recent = new Map<string, number[]>();

/** One sliding window for each App or the agent device-action source. */
function admitBanner(source: string, now: number): void {
  const window = (recent.get(source) ?? []).filter((at) => now - at < 60_000);
  if (window.length >= APP_NOTIFICATIONS_PER_MINUTE) {
    recent.set(source, window);
    throw new Error(
      `too many banners: at most ${APP_NOTIFICATIONS_PER_MINUTE} a minute — use a tag to update one instead of posting new ones`,
    );
  }
  recent.set(source, [...window, now]);
}

/** The main-process device action and its user-pressed probe share the task preferences. */
export async function showDeviceNotification(title: string, body: string, options?: { probe: boolean }): Promise<{ shown: boolean }> {
  const { notificationSettings, systemUsable } = await notificationPreferences();
  const { enabled, sound } = await notificationSettings();
  if (!enabled || !(await systemUsable())) return { shown: false };
  if (!options?.probe) admitBanner('device-action', Date.now());
  await showSystemBanner(Notification, 'device', { title, body, silent: !sound }).shown;
  return { shown: true };
}
const MAX_TITLE = 120;
const MAX_BODY = 500;
const MAX_TAG = 64;
const MAX_DATA_BYTES = 8 * 1024;

/** What a click opens (`open`): a tab of the App in a session, the App in a chat's panel, or a file where it lives. */
type BannerOpen = { session: string; tab: string } | { chat: string } | { file: BannerFile };

function parseOpen(manifest: ExtensionManifest, raw: unknown): BannerOpen | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('open is { session, tab? }, { chat } or { file }');
  const open = raw as Record<string, unknown>;
  const places = (['session', 'chat', 'file'] as const).filter((key) => open[key] !== undefined && open[key] !== null);
  if (places.length !== 1) throw new Error('open names one place: { session, tab? }, { chat } or { file }');
  if (open.tab !== undefined && places[0] !== 'session') throw new Error('tab is for a session: a chat opens the App in its panel, a file opens where it lives');
  if (places[0] === 'file') {
    const file = fileRefOf(open.file);
    if (!('id' in file)) throw new Error('open.file is a file\'s entry or ctx.file');
    // A project's file opens beside a page (G1), and a banner is no page: it names the App's tab or the file's session.
    if (isWorkspace(file) && !workspaceSession(file)) throw new Error('open.file is a chat\'s or a session\'s file: a project\'s file opens beside a page');
    return { file };
  }
  const id = open[places[0]];
  if (typeof id !== 'string' || !id) throw new Error(`open.${places[0]} is an id, as getContext() gives it`);
  if (places[0] === 'chat') return { chat: id };
  const tab = open.tab === undefined ? manifest.contributes.tabs[0]?.name : typeof open.tab === 'string' ? open.tab : null;
  if (!tab || !manifest.contributes.tabs.some((entry) => entry.name === tab)) throw new Error(`this App has no tab named: ${String(open.tab)}`);
  return { session: id, tab };
}

function parse(manifest: ExtensionManifest, raw: Record<string, unknown>) {
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  if (!title) throw new Error('notify needs a title');
  if (title.length > MAX_TITLE) throw new Error(`title is longer than ${MAX_TITLE} characters`);
  const body = raw.body === undefined ? '' : typeof raw.body === 'string' ? raw.body.trim() : null;
  if (body === null) throw new Error('body must be a string');
  if (body.length > MAX_BODY) throw new Error(`body is longer than ${MAX_BODY} characters`);
  const tag = raw.tag === undefined ? undefined : typeof raw.tag === 'string' ? raw.tag : null;
  if (tag === null || (tag !== undefined && (tag.length === 0 || tag.length > MAX_TAG))) {
    throw new Error(`tag must be a non-empty string of at most ${MAX_TAG} characters`);
  }
  let data: unknown;
  if (raw.data !== undefined) {
    const json = JSON.stringify(raw.data);
    if (json === undefined) throw new Error('data must be JSON-serialisable');
    if (Buffer.byteLength(json) > MAX_DATA_BYTES) throw new Error(`data is larger than ${MAX_DATA_BYTES} bytes`);
    data = JSON.parse(json) as unknown;
  }
  // Named by the call, as every target is; naming none, the App's own page opens.
  return { title, body, tag, data, open: parseOpen(manifest, raw.open) };
}

/**
 * The system's refusal, in words the extension can pass on. macOS answers
 * UNErrorDomain 1 (UNErrorCodeNotificationsNotAllowed) when gugu has no permission to notify.
 */
function refusalReason(systemError: string): string {
  if (/UNErrorDomain[^0-9]*1\b/.test(systemError)) {
    return 'the system does not allow gugu to show notifications (System Settings → Notifications)';
  }
  return `the system did not show the notification: ${systemError}`;
}

/**
 * @@@live-banners - Every banner whose click still counts, oldest first, with what ends it: a click, the person closing it,
 * the system's refusal, a replacement, another account shown (endBanners), or MAX_LIVE newer ones. A banner that slipped
 * into the system's notification list is not over: Windows says `close` with `timedOut` for that, macOS says nothing, and
 * a click there still arrives.
 */
const live = new Map<import('electron').Notification, (reason: string) => void>();
const MAX_LIVE = 100;

/** The window shows another account: no click on the banners so far counts any more, and whoever waits for one is told. */
export function endBanners(): void {
  for (const end of [...live.values()]) end('The account changed before the system showed the notification');
}

function showSystemBanner(
  Notification: typeof import('electron').Notification,
  source: 'extension' | 'device' | 'agent',
  { title, body, silent }: { title: string; body: string; silent: boolean },
) {
  const banner = new Notification({ title, body, silent });
  const click = Promise.withResolvers<boolean>();
  const shown = Promise.withResolvers<void>();
  const release = (clicked: boolean) => {
    live.delete(banner);
    click.resolve(clicked);
  };
  const end = (reason: string) => {
    release(false);
    shown.reject(new Error(reason));
  };
  live.set(banner, end);
  if (live.size > MAX_LIVE) live.values().next().value?.('Too many newer notifications');
  banner.on('close', ({ reason }) => {
    if (reason !== 'timedOut') end('The notification closed before the system showed it');
  });
  banner.once('click', () => release(true));
  banner.once('show', () => {
    log.info(`notification: ${source} banner shown`, { title });
    shown.resolve();
  });
  banner.once('failed', (_event, error) => {
    release(false);
    log.warn(`notification: OS refused ${source} banner`, { error: String(error) });
    shown.reject(new Error(refusalReason(String(error))));
  });
  try {
    banner.show();
  } catch (error) {
    release(false);
    throw error;
  }
  return { shown: shown.promise, clicked: click.promise, close: () => { release(false); banner.close(); } };
}

export const showAgentBanner = (banner: { title: string; body: string; silent: boolean }) => showSystemBanner(Notification, 'agent', banner);

/** The one native outlet, shared with device and agent notifications. Only the window calls this for Apps. */
export function showAppBanner(banner: { appId: string; title: string; body: string; silent: boolean }, account?: string) {
  admitBanner(JSON.stringify([account, banner.appId]), Date.now());
  return showSystemBanner(Notification, 'extension', banner);
}

async function targetOf(open: BannerOpen | null): Promise<NotificationTarget> {
  if (!open) return { kind: 'own' };
  if ('chat' in open) return { kind: 'chat', chatId: open.chat };
  if ('file' in open) {
    const { file } = open;
    if (isWorkspace(file)) {
      const sessionId = workspaceSession(file)!;
      return { kind: 'sessionFile', projectId: await projectOf(sessionId), sessionId, path: file.id };
    }
    const { chatOfItem } = await import('./app-files');
    const chatId = await chatOfItem(file.id);
    if (file.chat && file.chat !== chatId) throw new Error('The file does not belong to this chat');
    return { kind: 'chatFile', chatId, itemId: file.id };
  }
  return { kind: 'tab', projectId: await projectOf(open.session), sessionId: open.session, tab: open.tab };
}

async function projectOf(sessionId: string) {
  const { agentSessionContext } = await import('./app-agent-context');
  const projectId = (await agentSessionContext(sessionId))?.projectId;
  if (!projectId) throw new Error(`No session ${sessionId} on this computer`);
  return projectId;
}

/** The account authorizes the App and resolves its destination before asking the window to show anything. */
export async function showAppNotification(
  { extensionId, request }: { extensionId: string; request: Record<string, unknown> },
  deliver: (...args: Parameters<typeof deliverToApp>) => void,
): Promise<{ shown: true }> {
  const [{ appsService }, { notifyInWindow }, preferences] = await Promise.all([
    import('./apps-root'), import('./app-notification-window'), notificationPreferences(),
  ]);
  const service = appsService();
  const manifest = service.get(extensionId).manifest;
  const parsed = parse(manifest, request);
  const { enabled, sound } = await preferences.notificationSettings();
  if (!enabled) throw new Error('system notifications are turned off in gugu settings');
  const target = await targetOf(parsed.open);
  if (service !== appsService() || !service.isEnabled(extensionId) || !service.hasCapability(extensionId, 'notifications')) {
    throw new Error('This App cannot post notifications');
  }
  const event = {
    type: 'notificationClicked' as const,
    ...(parsed.tag === undefined ? {} : { tag: parsed.tag }),
    ...(parsed.data === undefined ? {} : { data: parsed.data }),
  };
  const click = await notifyInWindow({
    appId: extensionId, title: `${localizedManifestText(manifest, sessionHostLocale()).name}: ${parsed.title}`,
    body: parsed.body, silent: !sound, target, event,
  }, deliver);
  // Session file opens also record the output in the account's database. Only the background hears file clicks.
  void click.clicked.then(async (clicked) => {
    if (!clicked) return;
    try {
      if (target.kind === 'sessionFile') {
        const { projectId, sessionId, path } = target;
        await (await sessionActions()).openSessionFileForApp({ projectId, sessionId, path, ask: false });
      }
    } finally {
      if (click.remote || target.kind === 'sessionFile') deliver(extensionId, event, null);
    }
  }).catch((error: unknown) => log.warn('extension banner: click failed', { error: String(error) }));
  return { shown: true };
}
