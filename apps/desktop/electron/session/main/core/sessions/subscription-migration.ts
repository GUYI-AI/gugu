import { customModelRefFromOption, subscriptionModelRefFromOption } from '@gugu/session-core/models/custom-model';
import { eq } from 'drizzle-orm';
import type { SessionSummary } from '@gugu/session-core/acp';
import { acpAgentStatusBridge } from '@main/core/acp/agent-status-bridge';
import { ptySessionRegistry } from '@main/core/pty/pty-session-registry';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { parsePtySessionId } from '@shared/core/pty/ptySessionId';
import { stopExactSessionpageSession } from './session-transport-stop';
import { SubscriptionSessionsBusyError } from './subscription-sessions-busy';
import { sessionLife } from './session-life';

// #2507 Eligibility belongs to the harness connection, including engines with an API-key connection.
export type SubscriptionProvider = string;
export type LiveSession = { projectId: string; sessionId: string; busy: boolean; acp: boolean };

function acpBusy(summary: SessionSummary | undefined): boolean {
  return summary === undefined || summary.lifecycle !== 'ready'
    || summary.isGenerating
    || summary.pendingPermissionCount > 0
    || summary.queuedPromptCount > 0
    || summary.backgroundAgentCount > 0
    || summary.backgroundCommandCount > 0;
}

/** 此刻进程在跑的这一家的会话(两种腿);自定义模型有独立的凭据,不参与账号切换。 */
export function liveSessions(providerId: SubscriptionProvider, scope?: { connectionId: string; defaultId: string }): LiveSession[] {
  const usesConnection = (model: string | null | undefined) => {
    if (customModelRefFromOption(model)) return false;
    const subscription = subscriptionModelRefFromOption(model);
    return scope ? (subscription?.connectionId ?? scope.defaultId) === scope.connectionId : !subscription;
  };
  const live = new Map<string, LiveSession>();
  // Session life tracks running sessions, including side chats. Summaries report whether each run is busy.
  const summaries = acpAgentStatusBridge.current();
  for (const { sessionId, parentId } of sessionLife().running()) {
    // A side chat uses its parent's harness and configuration root, so it stops during the same account switch.
    const recordId = parentId ?? sessionId;
    const row = db.select({ projectId: sessions.projectId, provider: sessions.provider, config: sessions.config }).from(sessions).where(eq(sessions.id, recordId)).get();
    if (!row) throw new Error(`subscription switch: running session ${recordId} has no row`);
    if (row.provider !== providerId || !usesConnection(row.config?.model)) continue;
    live.set(sessionId, { projectId: row.projectId, sessionId, busy: acpBusy(summaries.get(sessionId)), acp: true });
  }
  for (const { metadata, ptySessionId } of ptySessionRegistry.listActiveSessions()) {
    if (metadata?.providerId !== providerId) continue;
    const parsed = parsePtySessionId(ptySessionId);
    if (!parsed) continue;
    const { projectId, leafId: sessionId } = parsed;
    const row = db.select({ status: sessions.agentStatus, config: sessions.config }).from(sessions).where(eq(sessions.id, sessionId)).get();
    if (!usesConnection(row?.config?.model)) continue;
    live.set(sessionId, { projectId, sessionId, busy: row?.status === 'working' || row?.status === 'needs_user', acp: false });
  }
  return [...live.values()];
}

/** A stop either ends the session's process or fails saying why; that failure stops the switch. */
export async function stopForSwitch(session: LiveSession): Promise<boolean> {
  return stopExactSessionpageSession({ ...session, reason: 'version-switch' });
}

export function assertSubscriptionSessionsIdle(
  providerId: SubscriptionProvider,
  live: LiveSession[],
  operation: 'switch' | 'reauthenticate' = 'switch',
): void {
  const busy = live.filter(session => session.busy).length;
  if (busy) throw new SubscriptionSessionsBusyError(providerId, busy, operation);
}

/** Migration reuses the same busy guard and stops idle processes before touching credentials. */
export async function prepareSubscriptionMigration(providerId: string): Promise<void> {
  const live = liveSessions(providerId);
  const busy = live.filter((session) => session.busy).length;
  if (busy) throw new SubscriptionSessionsBusyError(providerId, busy);
  for (const session of live) await stopForSwitch(session);
}
