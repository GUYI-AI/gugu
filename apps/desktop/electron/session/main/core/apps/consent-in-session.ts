import { randomUUID } from 'node:crypto';
import type { SessionpageSessionRespondRequest } from '@gugu/session-core/session-record/contract';
import { log } from '@main/lib/logger';
import {
  APP_INSTALL_DECLINE_OPTION,
  APP_INSTALL_OPTION,
  type AppApprovalDestination,
  type AppInstallAsk,
  type AppConsentRequester,
  type AppInstallConsentRequest,
  type AppInstallConsentResult,
} from '@shared/extensions/host-actions';
import { deviceKind } from '../../../../../shared/device-kind';
import { closeAppInstallConsent, requestAppInstallConsent } from './app-bridge-relay';

type SessionTimelineService = Awaited<ReturnType<typeof import('../session-extension-services').consentTimeline>>;

interface ConsentInSessionDependencies {
  /** The session timeline's `ask` and `respond`: the one place the ask is kept and every surface's answer settles it. */
  timeline: () => Promise<SessionTimelineService>;
  /** This computer's window; null on a Gugu server (no window — the session's approval is the only ask). */
  window: ((request: AppInstallConsentRequest, options: { raise: boolean }) => Promise<AppInstallConsentResult>) | null;
  closeWindow: (requestId: string) => Promise<void>;
}

const defaults: ConsentInSessionDependencies = {
  timeline: async () => (await import('../session-extension-services')).consentTimeline(),
  // A Gugu server has no window to draw it in. An account's process of this computer is built as one and has a window.
  window: process.env.GUGU_SERVER_MODE === '1' && deviceKind() === 'server' ? null : requestAppInstallConsent,
  closeWindow: closeAppInstallConsent,
};

function sessionInstallItem(
  requestId: string,
  request: AppInstallConsentRequest,
  requester: AppConsentRequester,
  ask: AppInstallConsentRequest,
  approvalChatId?: string,
): Parameters<SessionTimelineService['ask']>[1] {
  return {
    itemId: requestId,
    kind: 'permission',
    // What a surface that does not know this kind shows; those that do draw the App, the agent and their own sheet.
    title: request.removeVariant ? `${requester.name}: remove fork ${request.removeVariant.name} from ${request.manifest.name}` : `${requester.name}: install ${request.manifest.name}`,
    options: [
      { optionId: APP_INSTALL_OPTION, name: request.removeVariant ? 'Remove fork' : 'Install', kind: 'allow_once' },
      { optionId: APP_INSTALL_DECLINE_OPTION, name: request.removeVariant ? 'Keep fork' : 'Do not install', kind: 'reject_once' },
    ],
    origin: { source: 'app-install', payload: { request: ask, ...(approvalChatId ? { approvalChatId } : {}) } satisfies AppInstallAsk },
  };
}

/**
 * D-31 (owner 10-06「怎么符合用户思维和操作路径怎么来」): an agent's App install is asked of the person as an approval in that
 * agent's session — kept on its timeline (L11 复核 67: a chat-UI session and a terminal one alike), wherever they follow it:
 * the phone's timeline, another desktop, the private chat's band — and the first answer settles it. This window draws the
 * same ask too, in front of the person only when they are at this computer (the window's `raiseForPerson`). Only an install
 * answered on a sheet that showed what it may do is taken (the manifest's fingerprint comes back with it): a surface that
 * draws it as a bare Install button is refused, and the ask stays. The person's clock (`INSTALL_CONSENT_HUMAN_WINDOW_MS`)
 * is the app-install source's deadline in asks/sources.ts — unanswered, the ask is withdrawn and the agent told it timed
 * out; the agent's call going away (its turn stopped) withdraws it too. No such session here: this window alone asks.
 */
export async function askInstallInSession(
  sessionId: string,
  request: AppInstallConsentRequest,
  requester: AppConsentRequester,
  dependencies: ConsentInSessionDependencies = defaults,
  callSignal?: AbortSignal,
  approval?: AppApprovalDestination,
): Promise<AppInstallConsentResult> {
  if (approval && (approval.agentUserId !== requester.agentUserId || request.removeVariant)) {
    throw new Error('App approval requires the calling agent on its own host');
  }
  const requestId = randomUUID();
  const ask: AppInstallConsentRequest = { ...request, requestId, requester };
  const timeline = await dependencies.timeline();
  try {
    const answered = timeline.ask(
      sessionId,
      sessionInstallItem(requestId, request, requester, ask, approval?.chatId),
      {
        signal: callSignal,
        ...(approval ? { onOpened: () => approval.post(requestId, request.manifest.name, requester.name) } : {}),
        refuse: (answer) =>
          answer.optionId === APP_INSTALL_OPTION && answer.digest !== request.manifestDigest
            ? 'An App install is answered on the sheet that shows what it may do — this one did not show it (update Gugu here, or answer it on another of your screens)'
            : null,
      }
    );
    let inSession = true;
    void answered.then((result) => {
      if (result === 'unavailable') inSession = false;
    });
    // This window's sheet answers through the session too, so who answered is recorded the same way everywhere.
    // A Gugu server has no window: the session's approval is the only ask, and there is no sheet here to wait on.
    const here = dependencies.window ? dependencies.window(ask, { raise: true }) : null;
    void here
      ?.then(async (answer) => {
        // I8 Closed here (Esc, the scrim) is no answer: the ask stays in the session, for the band or another screen.
        if (answer.outcome === 'timeout' || answer.outcome === 'dismissed' || !inSession) return;
        const confirmed = answer.outcome === 'confirmed';
        const reply: SessionpageSessionRespondRequest = {
          conversationId: sessionId,
          itemId: requestId,
          kind: 'permission',
          optionId: confirmed ? APP_INSTALL_OPTION : APP_INSTALL_DECLINE_OPTION,
          // The sheet here showed this manifest.
          ...(confirmed ? { digest: request.manifestDigest } : {}),
          by: 'desktop',
        };
        await timeline.respond(reply);
      })
      .catch((error: unknown) => log.warn('The install sheet in this window could not answer the session:', error));
    const result = await answered;
    if (result === 'unavailable') {
      if (!here) throw new Error('This Gugu server has no window and the agent has no session to ask in');
      return await here;
    }
    if (result === 'timeout' && !request.removeVariant) rememberUnanswered(request.manifestDigest, sessionId, requestId);
    if (result === 'withdrawn' || result === 'timeout') return { outcome: result === 'timeout' ? 'timeout' : 'dismissed' };
    return { outcome: result.optionId === APP_INSTALL_OPTION ? 'confirmed' : 'declined' };
  } finally {
    // Answered on another surface (or ran out): the sheet here goes.
    void dependencies.closeWindow(requestId).catch(() => undefined);
  }
}

/**
 * The installs that ran out unanswered, by manifest fingerprint: whose request it was. The ask itself is gone (nothing
 * waits, nothing can be approved late); this only says who to tell when the person installs that same manifest from the
 * App's card afterwards. Kept in this process for a day, then forgotten — a restart forgets them too.
 */
const UNANSWERED_KEPT_MS = 24 * 60 * 60 * 1000;
type Unanswered = { sessionId: string; requestId: string; at: number };
const unanswered = new Map<string, Unanswered[]>();

function rememberUnanswered(manifestDigest: string, sessionId: string, requestId: string, now = Date.now()): void {
  for (const [digest, requests] of unanswered) {
    const kept = requests.filter((request) => now - request.at < UNANSWERED_KEPT_MS);
    if (kept.length > 0) unanswered.set(digest, kept);
    else unanswered.delete(digest);
  }
  // One per session: asking again for the same manifest replaces its earlier request.
  unanswered.set(manifestDigest, [...(unanswered.get(manifestDigest) ?? []).filter((request) => request.sessionId !== sessionId), { sessionId, requestId, at: now }]);
}

/** Tell a session the outcome of a request of its own that had run out: the durable result every late human answer uses. */
async function tellSession(sessionId: string, requestId: string, result: unknown): Promise<void> {
  const { reportHumanToolDelivery } = await import('../asks/human-tool-results');
  reportHumanToolDelivery({ id: randomUUID(), requestId, sessionId, tool: 'app_install', messageId: randomUUID(), state: 'finished', result });
}

/** A shared installer has no Ask identity. Tell timed-out callers the App is here without answering any Ask. */
export async function installedFromCard(
  installed: { manifestDigest: string; id: string; name: string; version: string },
  dependencies: { tell: typeof tellSession; now: () => number } = { tell: tellSession, now: Date.now },
): Promise<void> {
  const { manifestDigest } = installed;
  const ranOut = (unanswered.get(manifestDigest) ?? []).filter((request) => dependencies.now() - request.at < UNANSWERED_KEPT_MS);
  unanswered.delete(manifestDigest);
  for (const { sessionId, requestId } of ranOut) {
    await dependencies.tell(sessionId, requestId, {
      installed: true,
      outcome: 'installed_from_card',
      id: installed.id,
      name: installed.name,
      version: installed.version,
      next: `Your earlier request to install ${installed.name} had run out unanswered. Your owner has now installed it on this computer from its card in the chat. `
        + `catalog_call app_search { query: "${installed.id}" } says what it gives you; do not ask to install it again.`,
    }).catch((error: unknown) => log.warn(`Session ${sessionId} was not told ${installed.id} was installed from its card: ${error instanceof Error ? error.message : String(error)}`));
  }
}
