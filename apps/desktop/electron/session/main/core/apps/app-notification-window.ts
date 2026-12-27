import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { localizedManifestText } from '@shared/extensions/catalog';
import { extensionTabKind, isValidExtensionId } from '@shared/extensions/manifest';
import { isWorkspace, workspaceSession } from '@shared/extensions/app-runtime-protocol';
import { accountProcessModeOn } from '../../../../../shared/account-process-mode';
import { windowAsker } from '../../../../foundation/server/window-calls';
import { appSessionPane, log, notificationFocus, notificationPreferences, sessionActions, sessionHostLocale } from '../session-extension-services';
import { systemNotificationsUsable } from '../agent-hooks/system-notifications';
import { appsService, windowAppSelection } from './apps-root';
import { parse, showAgentBanner, showAppBanner, type BannerOpen } from './app-notifications';
import type { deliverToApp } from './app-surface-events';
import { screenOf } from '../../../../../shared/device-kind';

const id = z.string().min(1);
const target = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('own') }),
  z.object({ kind: z.literal('chat'), chatId: id }),
  z.object({ kind: z.literal('chatFile'), chatId: id, itemId: id }),
  z.object({ kind: z.literal('tab'), sessionId: id, projectId: id, tab: id }),
  z.object({ kind: z.literal('sessionFile'), sessionId: id, projectId: id, path: id }),
]);
type NotificationTarget = z.infer<typeof target>;
const banner = z.object({
  appId: id.refine(isValidExtensionId), title: id, body: z.string(), silent: z.boolean(), target,
  event: z.object({ type: z.literal('notificationClicked'), tag: id.optional(), data: z.unknown().optional() }),
});
type Banner = z.infer<typeof banner>;
const agentBanner = banner.pick({ title: true, body: true, silent: true });
type AgentBanner = z.infer<typeof agentBanner>;
type Deliver = (...args: Parameters<typeof deliverToApp>) => void;
type Selection = ReturnType<typeof windowAppSelection>;

const byTag = new Map<string, ReturnType<typeof showAppBanner>>();

/** Every banner of this window, an App's or an agent's. A click must belong to this visit to the account, including A → B → A. */
async function raise(selection: Selection, banner: () => ReturnType<typeof showAppBanner>) {
  const current = () => windowAppSelection() === selection;
  if (!(await systemNotificationsUsable())) throw new Error('this computer has no system notification service running');
  const focus = await notificationFocus();
  if (!current()) throw new Error('Account changed before showing the notification');
  const native = banner();
  const clicked = native.clicked.then((pressed) => {
    if (!pressed || !current()) return false;
    focus();
    return true;
  });
  return { native, clicked, current };
}

/** The end of a navigation belongs to this visit to the account too. */
async function show(input: Banner, selection: Selection, deliver: Deliver): Promise<{ clicked: Promise<boolean> }> {
  const { appId, event, target } = input;
  const key = event.tag && JSON.stringify([selection?.accountId, appId, event.tag]);
  const { native, clicked: pressed, current } = await raise(selection, () => {
    const next = showAppBanner(input, selection?.accountId);
    if (key) {
      byTag.get(key)?.close();
      byTag.set(key, next);
    }
    return next;
  });
  const forget = () => { if (key && byTag.get(key) === native) byTag.delete(key); };
  try {
    await native.shown;
    if (!current()) {
      native.close();
      throw new Error('Account changed while showing the notification');
    }
  } catch (error) {
    forget();
    throw error;
  }
  const clicked = pressed.then(async (here) => {
    forget();
    if (!here) return false;
    if (target.kind === 'sessionFile') return current();
    try {
      if (target.kind === 'tab') {
        const pane = await appSessionPane();
        if (!current()) return false;
        await pane.revealAppTabInSession({ projectId: target.projectId, sessionId: target.sessionId, tabKind: extensionTabKind(appId, target.tab) });
      } else {
        const { actInWindow } = await import('./app-bridge-relay');
        if (!current()) return false;
        await actInWindow(target.kind === 'chatFile'
          ? { kind: 'openChatFile', chatId: target.chatId, itemId: target.itemId }
          : { kind: 'openApp', extensionId: appId, ...(target.kind === 'chat' ? { chatId: target.chatId } : {}) });
      }
    } catch (error) {
      log.warn('extension banner: could not open what a banner click names', { error: String(error) });
    }
    if (!current()) return false;
    // A click is still useful to the App when navigation failed.
    deliver(appId, event, target.kind === 'own' ? 'own' : target.kind === 'tab' ? { session: target.sessionId }
      : target.kind === 'chat' ? { chat: target.chatId } : null);
    return true;
  });
  return { clicked };
}

/** An agent waits for the person. A refusal by the system is logged where the banner is made. */
async function raiseAgent(input: AgentBanner, selection: Selection) {
  const { native, clicked } = await raise(selection, () => showAgentBanner(input));
  void native.shown.catch(() => undefined);
  return { clicked };
}

// The window answers show immediately upon OS acknowledgement. The account separately awaits the one click or close,
// as it does for the last page closing. A fast click cannot get lost between the two calls.
const receipts = new WeakMap<NonNullable<Selection>, Map<string, Promise<boolean>>>();
const receipt = z.object({ shown: z.literal(true), id });
const request = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('show'), banner }),
  z.object({ kind: z.literal('agent'), banner: agentBanner }),
  z.object({ kind: z.literal('clicked'), id }),
]);

export type NotificationRequest = z.infer<typeof request>;

export async function answerNotificationWindow(input: unknown, account: string): Promise<unknown> {
  const selection = windowAppSelection();
  if (!selection || !account || selection.accountId !== account) throw new Error('This window is not showing that account');
  const action = request.parse(input);
  if (action.kind === 'clicked') {
    const pending = receipts.get(selection);
    const clicked = pending?.get(action.id);
    if (!pending || !clicked) throw new Error('Unknown notification');
    pending.delete(action.id);
    return clicked;
  }
  const { clicked } = action.kind === 'agent' ? await raiseAgent(action.banner, selection)
    : await show(action.banner, selection, (await import('./app-surface-events')).deliverToApp);
  const pending = receipts.get(selection) ?? new Map<string, Promise<boolean>>();
  receipts.set(selection, pending);
  const key = randomUUID();
  pending.set(key, clicked);
  return { shown: true, id: key };
}

async function notifyInWindow(input: Banner, deliver: Deliver) {
  const call = windowAsker('appNotification');
  if (!call) {
    if (screenOf() !== 'here' || accountProcessModeOn()) throw new Error('No window is serving App notifications');
    return { ...await show(input, windowAppSelection(), deliver), remote: false };
  }
  const result = receipt.parse(await call({ kind: 'show', banner: input }));
  const clicked = call({ kind: 'clicked', id: result.id }).then((answer) => z.boolean().parse(answer));
  return { clicked, remote: true };
}

/**
 * An agent's banner, shown by the window of its account; true once the person clicks it and the window is in front. The
 * caller opens the session then: the account knows it, not the window. Nothing on a Gugu server, which has no screen.
 */
export async function agentBannerClicked(input: AgentBanner): Promise<boolean> {
  const call = windowAsker('appNotification');
  if (call) {
    const { id: shown } = receipt.parse(await call({ kind: 'agent', banner: input }));
    return z.boolean().parse(await call({ kind: 'clicked', id: shown }));
  }
  if (screenOf() !== 'here') return false;
  return (await raiseAgent(input, windowAppSelection())).clicked;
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
  const preferences = await notificationPreferences();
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
