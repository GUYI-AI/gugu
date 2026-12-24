import { guguLinkScheme, guguLink, type GuguLinkTarget, type OpenTarget } from '@gugu/core/shared/ui/guguLink';
import type { AppHostAction, AppHostActionResult, LinkClickSource } from '@shared/extensions/host-actions';
import { openLinkWith, type LinkOpenOutcome } from '@shared/extensions/open-link';
import { appSessionPane, sessionHostLocale } from '../session-extension-services';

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
export async function openLink(raw: string | OpenTarget, groupParticipantRequestId?: string, source?: LinkClickSource, asker?: (action: AppHostAction) => Promise<AppHostActionResult>): Promise<LinkOpenOutcome> {
  const [{ appsService }, surfaceEvents, { sessionHere }, { actInWindow, listedSessionProject }] = await Promise.all([
    import('./apps-root'),
    import('./app-surface-events'),
    import('./app-show-session'),
    import('./app-bridge-relay'),
  ]);
  const { sendAppLink } = await import('./app-link-events');
  let delivery: Promise<void> | undefined;
  const outcome = await openLinkWith(
    {
      installed: () => appsService().list().extensions,
      isEnabled: (id) => appsService().isEnabled(id),
      withheld: (id) => appsService().withheld(id)?.message,
      locale: sessionHostLocale,
      // An archived session of this computer only when the opener named its project (任务历史 opens those).
      sessionProject: async (sessionId, hint) =>
        (await sessionHere(sessionId, { archived: Boolean(hint?.projectId && !hint.deviceId) })) ?? listedSessionProject(sessionId, hint),
      agentSession: async (agentId, deviceId) => (opening ? opening.agentSession(agentId, deviceId) : null),
      // App 面上那一格仍叫 sessionId(App 层那一刀改名);它的值就是那条会话的 id。
      reveal: async ({ sessionId, ...target }) =>
        (await appSessionPane()).revealAppTabInSession({ ...target, sessionId: sessionId }),
      openApp: async (appId, tab, chatId) => {
        const opened = await actInWindow({ kind: 'openApp', extensionId: appId, tab, ...(chatId ? { chatId } : {}) });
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
        if (event.type !== 'link') throw new Error('Expected an App link');
        delivery = sendAppLink({ kind: 'app', appId: id, tab: event.tab, path: event.path, query: event.query, opened });
      },
    },
    raw,
  );
  // The shared navigation callback is synchronous. Do not report success before the window has the event.
  try {
    await delivery;
    return outcome;
  } catch (error) {
    if (outcome.kind !== 'opened' || outcome.target.kind !== 'app') throw error;
    return { kind: 'failed', reason: 'open-failed', name: outcome.target.extensionId, detail: error instanceof Error ? error.message : String(error) };
  }
}
