import { guguLinkScheme, guguLink, type GuguLinkTarget, type OpenTarget } from '@gugu/core/shared/ui/guguLink';
import type { MessageItem } from '@gugu/core/shared/types/chat';
import type { ExtensionHostAction, ExtensionHostActionResult } from '@shared/extensions/host-actions';
import { openLinkWith, type LinkOpenOutcome } from '@shared/extensions/open-link';
import { sessionExtensionServices as sessionServices } from '../session-extension-services';

function currentLinkScheme(): string {
  return guguLinkScheme({ tier: process.env.GUGU_TIER, devLaunch: Boolean(process.defaultApp) });
}

/** Pure generation is shared by a page, phone and program; callers resolve their own default tab. */
export const linkTo = (target: Exclude<GuguLinkTarget, { kind: 'server-login' }>, external = false): string =>
  guguLink(target, external || (target.kind !== 'chat' && target.kind !== 'file') ? currentLinkScheme() : undefined);

/**
 * What only the app's main process knows when a session is opened (set at boot): the session an agent runs (its mapping on
 * this computer, else its machine's session list) and the platform recovery a session here gets before it is shown.
 */
type SessionOpening = {
  agentSession(agentId: string, deviceId?: string): Promise<{ sessionId: string; deviceId?: string } | null>;
  ensureReady(sessionId: string): Promise<void>;
};
let opening: SessionOpening | null = null;
export function setSessionOpening(next: SessionOpening | null): void {
  opening = next;
}

/**
 * The live path: main.ts hands every URL the OS gives it to this, and every click that opens a session comes here.
 * `asker`: an App page's link goes to that page's window as its own action, so it opens where the page is.
 */
export async function openLink(raw: string | OpenTarget, groupParticipantRequestId?: string, source?: { message?: MessageItem }, asker?: (action: ExtensionHostAction) => Promise<ExtensionHostActionResult>): Promise<LinkOpenOutcome> {
  const [{ extensionsService }, surfaceEvents, { sessionHere }, { actInWindow, listedSessionProject }] = await Promise.all([
    import('./extensions-root'),
    import('./extension-surface-events'),
    import('./extension-show-session'),
    import('./extension-bridge-relay'),
  ]);
  return await openLinkWith(
    {
      installed: () => extensionsService().list().extensions,
      isEnabled: (id) => extensionsService().isEnabled(id),
      locale: sessionServices.locale,
      // An archived session of this computer only when the opener named its project (任务历史 opens those).
      sessionProject: async (sessionId, hint) =>
        (await sessionHere(sessionId, { archived: Boolean(hint?.projectId && !hint.deviceId) })) ?? listedSessionProject(sessionId, hint),
      agentSession: async (agentId, deviceId) => (opening ? opening.agentSession(agentId, deviceId) : null),
      // App 面上那一格仍叫 sessionId(App 层那一刀改名);它的值就是那条会话的 id。
      reveal: async ({ sessionId, ...target }) =>
        (await import('@main/core/sessions/session-pane-open')).revealExtensionTabInSession({ ...target, sessionId: sessionId }),
      openApp: async (extensionId, tab, chatId) => {
        const opened = await actInWindow({ kind: 'openApp', extensionId, tab, ...(chatId ? { chatId } : {}) });
        if (!opened || (typeof opened === 'object' && 'navigated' in opened)) throw new Error('The window did not return where the App opened');
        return opened;
      },
      resourceChat: async (chatId) => (await import('./app-files')).resourceChatOf(chatId),
      // The account shell resolves the assistant's task records first; desktop Markdown and OS links both come here.
      openResource: async (target) => {
        const action = { kind: 'openLinkTarget' as const, target, ...(source ? { source } : {}) };
        const result = await (asker ? asker(action) : actInWindow(action));
        if (result && typeof result === 'object' && 'navigated' in result) throw new Error('Unexpected navigation response');
        return result;
      },
      bringUp: async (session) => {
        if (await sessionHere(session.sessionId)) await opening?.ensureReady(session.sessionId);
        await surfaceEvents.bringSessionUp({ ...session, ...(groupParticipantRequestId ? { groupParticipantRequestId } : {}) });
      },
      deliver: (id, event, opened) => {
        surfaceEvents.deliverToExtension(id, event, opened);
      },
    },
    raw,
  );
}
