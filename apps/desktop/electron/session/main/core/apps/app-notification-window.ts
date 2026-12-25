import { extensionTabKind } from '@shared/extensions/manifest';
import { appSessionPane, log, notificationFocus } from '../session-extension-services';
import { systemNotificationsUsable } from '../agent-hooks/system-notifications';
import { showAppBanner } from './app-notifications';
import type { deliverToApp } from './app-surface-events';

export type NotificationTarget =
  | { kind: 'own' }
  | { kind: 'chat'; chatId: string }
  | { kind: 'chatFile'; chatId: string; itemId: string }
  | { kind: 'tab'; sessionId: string; projectId: string; tab: string }
  | { kind: 'sessionFile'; sessionId: string; projectId: string; path: string };
type Banner = {
  appId: string;
  title: string;
  body: string;
  silent: boolean;
  target: NotificationTarget;
  event: { type: 'notificationClicked'; tag?: string; data?: unknown };
};
type Deliver = (...args: Parameters<typeof deliverToApp>) => void;

const byTag = new Map<string, ReturnType<typeof showAppBanner>>();

/** Shows an App's banner; `clicked` answers whether the person pressed it, once what it names is open and the App told. */
export async function notifyInWindow(input: Banner, deliver: Deliver): Promise<{ clicked: Promise<boolean> }> {
  if (process.env.GUGU_SERVER_MODE === '1') throw new Error('No window is serving App notifications');
  const { appId, event, target } = input;
  if (!(await systemNotificationsUsable())) throw new Error('this computer has no system notification service running');
  const focus = await notificationFocus();
  const key = event.tag && JSON.stringify([appId, event.tag]);
  const native = showAppBanner(input);
  if (key) {
    byTag.get(key)?.close();
    byTag.set(key, native);
  }
  const forget = () => { if (key && byTag.get(key) === native) byTag.delete(key); };
  try {
    await native.shown;
  } catch (error) {
    forget();
    throw error;
  }
  const clicked = native.clicked.then(async (pressed) => {
    forget();
    if (!pressed) return false;
    focus();
    if (target.kind === 'sessionFile') return true;
    try {
      if (target.kind === 'tab') {
        await (await appSessionPane()).revealAppTabInSession({ projectId: target.projectId, sessionId: target.sessionId, tabKind: extensionTabKind(appId, target.tab) });
      } else {
        const { actInWindow } = await import('./app-bridge-relay');
        await actInWindow(target.kind === 'chatFile'
          ? { kind: 'openChatFile', chatId: target.chatId, itemId: target.itemId }
          : { kind: 'openApp', extensionId: appId, ...(target.kind === 'chat' ? { chatId: target.chatId } : {}) });
      }
    } catch (error) {
      log.warn('extension banner: could not open what a banner click names', { error: String(error) });
    }
    // A click is still useful to the App when navigation failed.
    deliver(appId, event, target.kind === 'own' ? 'own' : target.kind === 'tab' ? { session: target.sessionId }
      : target.kind === 'chat' ? { chat: target.chatId } : null);
    return true;
  });
  return { clicked };
}
