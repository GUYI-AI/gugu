import { customModelRefFromOption } from '@gugu/session-core/models/custom-model';
import { eq, inArray } from 'drizzle-orm';
import type { SessionSummary } from '@gugu/session-core/acp';
import { acpAgentStatusBridge } from '@main/core/acp/agent-status-bridge';
import { LocalExecutionContext } from '@main/core/execution-context/local-execution-context';
import { ptySessionRegistry } from '@main/core/pty/pty-session-registry';
import { listTmuxSessionNames } from '@main/core/pty/tmux-session-name';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { parsePtySessionId } from '@shared/core/pty/ptySessionId';
import { sessionsAliveInTmux } from './session-process';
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

const terminalBusy = (status: string | null | undefined) => status === 'working' || status === 'needs_user';

/**
 * 此刻进程在跑的这一家的会话(两种腿,宿主重启后还没接回的 tmux 终端也算);自定义模型有独立的凭据,不参与账号切换。
 */
export async function liveSessions(providerId: SubscriptionProvider): Promise<LiveSession[]> {
  const live = new Map<string, LiveSession>();
  // Session life tracks running sessions, including side chats. Summaries report whether each run is busy.
  const summaries = acpAgentStatusBridge.current();
  for (const { sessionId, parentId } of sessionLife().running()) {
    // A side chat uses its parent's harness and configuration root, so it stops during the same account switch.
    const recordId = parentId ?? sessionId;
    const row = db.select({ projectId: sessions.projectId, provider: sessions.provider, config: sessions.config }).from(sessions).where(eq(sessions.id, recordId)).get();
    if (!row) throw new Error(`subscription switch: running session ${recordId} has no row`);
    if (row.provider !== providerId || customModelRefFromOption(row.config?.model)) continue;
    live.set(sessionId, { projectId: row.projectId, sessionId, busy: acpBusy(summaries.get(sessionId)), acp: true });
  }
  for (const { metadata, ptySessionId } of ptySessionRegistry.listActiveSessions()) {
    if (metadata?.providerId !== providerId) continue;
    const parsed = parsePtySessionId(ptySessionId);
    if (!parsed) continue;
    const { projectId, leafId: sessionId } = parsed;
    const row = db.select({ status: sessions.agentStatus, config: sessions.config }).from(sessions).where(eq(sessions.id, sessionId)).get();
    if (customModelRefFromOption(row?.config?.model)) continue;
    live.set(sessionId, { projectId, sessionId, busy: terminalBusy(row?.status), acp: false });
  }
  // Windows 上会话不跑在 tmux 里(pty-spawn-platform.ts),不问它。
  const inTmux = process.platform === 'win32' ? [] : [...sessionsAliveInTmux(await listTmuxSessionNames(new LocalExecutionContext()))];
  const detached = inTmux.filter((id) => !live.has(id));
  if (detached.length) for (const row of db.select().from(sessions).where(inArray(sessions.id, detached)).all()) {
    if (row.provider !== providerId || customModelRefFromOption(row.config?.model)) continue;
    live.set(row.id, { projectId: row.projectId, sessionId: row.id, busy: terminalBusy(row.agentStatus), acp: false });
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
  const live = await liveSessions(providerId);
  const busy = live.filter((session) => session.busy).length;
  if (busy) throw new SubscriptionSessionsBusyError(providerId, busy);
  for (const session of live) await stopForSwitch(session);
}
