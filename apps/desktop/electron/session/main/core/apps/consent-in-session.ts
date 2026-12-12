import { randomUUID } from 'node:crypto';
import { powerMonitor } from 'electron';
import type { SessionpageSessionRespondRequest } from '@gugu/session-core/session-record/contract';
import { log } from '@main/lib/logger';
import {
  APP_INSTALL_DECLINE_OPTION,
  APP_INSTALL_OPTION,
  appInstallAskOf,
  type AppInstallAsk,
  type AppConsentRequester,
  type AppInstallConsentRequest,
  type AppInstallConsentResult,
} from '@shared/extensions/host-actions';
import { closeAppInstallConsent, requestAppInstallConsent } from './app-bridge-relay';

/**
 * D-31 Someone is at this computer: input within this many seconds. Only then does an agent's install ask come in front of
 * them here (show + focus + steal), the way the owner verified it by eye (「会跳到眼前」 — someone in another app never saw a
 * sheet drawn behind it). With nobody here it is drawn in the window without raising it: L11 (复核 61) found the ask
 * stealing the focus of a computer nobody looked at while the person talked to the agent from their phone or another desktop,
 * and there the same ask is an approval in the agent's session already.
 */
export const IN_USE_IDLE_SECONDS = 60;

type SessionTimelineService = Awaited<ReturnType<typeof import('../session-extension-services').consentTimeline>>;

interface ConsentInSessionDependencies {
  /** The session timeline's `ask` and `respond`: the one place the ask is kept and every surface's answer settles it. */
  timeline: () => Promise<SessionTimelineService>;
  /** Seconds since the last keyboard or mouse input on this computer. */
  idleSeconds: () => number;
  /** This computer's window; null on a Gugu server (no window — the session's approval is the only ask). */
  window: ((request: AppInstallConsentRequest, options: { raise: boolean }) => Promise<AppInstallConsentResult>) | null;
  closeWindow: (requestId: string) => Promise<void>;
}

/**
 * TEST-ONLY, env-gated (GUGU_SESSION_TEST_HOOKS=1): a rig sets `__guguConsentInUseForTest = { idleSeconds, raised: [] }` on the
 * main process over its inspector — the reading is taken from it, and a raise is recorded there instead of done: on a shared
 * machine (mac1) a raised window comes in front of whoever is using it (125 10-06). Unset in production.
 */
type InUseTestHook = { idleSeconds: number; raised: string[] };
function inUseTestHook(): InUseTestHook | null {
  if (process.env.GUGU_SESSION_TEST_HOOKS !== '1') return null;
  const hook = (globalThis as { __guguConsentInUseForTest?: Partial<InUseTestHook> }).__guguConsentInUseForTest;
  return hook && typeof hook.idleSeconds === 'number' && Array.isArray(hook.raised) ? (hook as InUseTestHook) : null;
}

const defaults: ConsentInSessionDependencies = {
  timeline: async () => (await import('../session-extension-services')).consentTimeline(),
  idleSeconds: () => inUseTestHook()?.idleSeconds ?? powerMonitor.getSystemIdleTime(),
  // A Gugu server (GUGU_SERVER_MODE, embedded-boot's HEADLESS_SERVER) has no window to draw it in.
  window: process.env.GUGU_SERVER_MODE === '1'
    ? null
    : (request, { raise }) => {
        const hook = inUseTestHook();
        if (hook && raise && request.requestId) hook.raised.push(request.requestId);
        return requestAppInstallConsent(request, { raise: raise && !hook });
      },
  closeWindow: closeAppInstallConsent,
};

function sessionInstallItem(
  requestId: string,
  request: AppInstallConsentRequest,
  requester: AppConsentRequester,
  ask: AppInstallConsentRequest,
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
    origin: { source: 'app-install', payload: { request: ask } satisfies AppInstallAsk },
  };
}

/**
 * D-31 (owner 10-06「怎么符合用户思维和操作路径怎么来」): an agent's App install is asked of the person as an approval in that
 * agent's session — kept on its timeline (L11 复核 67: a chat-UI session and a terminal one alike), wherever they follow it:
 * the phone's timeline, another desktop, the private chat's band — and the first answer settles it. This window draws the
 * same ask too, in front of the person only when they are at this computer (`IN_USE_IDLE_SECONDS`). Only an install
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
  callSignal?: AbortSignal
): Promise<AppInstallConsentResult> {
  const requestId = randomUUID();
  const ask: AppInstallConsentRequest = { ...request, requestId, requester };
  const raise = dependencies.idleSeconds() < IN_USE_IDLE_SECONDS;
  const timeline = await dependencies.timeline();
  try {
    const answered = timeline.ask(
      sessionId,
      sessionInstallItem(requestId, request, requester, ask),
      {
        signal: callSignal,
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
    const here = dependencies.window ? dependencies.window(ask, { raise }) : null;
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

/**
 * The person installed an App from its card in a chat, on a sheet that showed this manifest (`installed.manifestDigest`).
 * An agent here may be waiting on them for the same install: `app_install { market, chat_id }` put that card in the chat
 * and asks in its session. Their yes on the card is the answer to that ask too — the same manifest, on this computer — so
 * it is settled the way every surface settles it (the session's `respond`, the first answer wins) and the agent's call goes
 * on as the market's install. An ask about another manifest (the market's version moved on since the card) stays asked.
 *
 * An ask that had already run out is not answered — it is gone. The agent that made it is told the App is here now
 * (owner 12-10: installing from the card it sent and having to tell it so by hand 「没啥道理」): a fact, never a late approval.
 */
export async function installedFromCard(
  installed: { manifestDigest: string; id: string; name: string; version: string },
  dependencies: { timeline: ConsentInSessionDependencies['timeline']; tell: typeof tellSession; now: () => number } = { timeline: defaults.timeline, tell: tellSession, now: Date.now },
): Promise<void> {
  const { manifestDigest } = installed;
  const { hostAsks } = await import('../asks/host-asks');
  const waiting = [...hostAsks].flatMap(([conversationId, asks]) =>
    [...asks.values()].flatMap(({ request }) => {
      const install = appInstallAskOf(request.origin)?.request;
      return install && !install.removeVariant && install.manifestDigest === manifestDigest ? [{ conversationId, itemId: request.itemId }] : [];
    })
  );
  if (waiting.length > 0) {
    const { respond } = await dependencies.timeline();
    for (const { conversationId, itemId } of waiting) {
      const result = await respond({ conversationId, itemId, kind: 'permission', optionId: APP_INSTALL_OPTION, digest: manifestDigest, by: 'card' });
      if (!result.ok) log.warn(`The install agreed to on the App's card did not answer the ask in session ${conversationId}: ${result.error.message}`);
    }
  }
  const ranOut = (unanswered.get(manifestDigest) ?? []).filter((request) => dependencies.now() - request.at < UNANSWERED_KEPT_MS);
  unanswered.delete(manifestDigest);
  // A session answered just now has its own result; one asked again after running out is in `waiting`.
  for (const { sessionId, requestId } of ranOut.filter((request) => !waiting.some((ask) => ask.conversationId === request.sessionId))) {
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
