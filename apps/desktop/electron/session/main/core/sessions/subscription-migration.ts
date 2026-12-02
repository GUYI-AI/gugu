import { customModelRefFromOption } from '@gugu/session-core/models/custom-model';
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

/** Claude / Codex,以及有 API Key 连接的家(#2507)—— 能不能切由 `harness-connections` 判。 */
export type SubscriptionProvider = string;
export type LiveSession = { projectId: string; sessionId: string; busy: boolean; acp: boolean };

/** 停一条会话等它的进程退出,一轮最多 10 s(`stop_pending` = 信号发了、还没退)。几轮都没退才报失败。 */
const STOP_ATTEMPTS = 3;

function acpBusy(summary: SessionSummary | undefined): boolean {
  return summary === undefined || summary.lifecycle !== 'ready'
    || summary.isGenerating
    || summary.pendingPermissionCount > 0
    || summary.queuedPromptCount > 0
    || summary.backgroundAgentCount > 0
    || summary.backgroundCommandCount > 0;
}

/** 此刻进程在跑的这一家的会话(两种腿);自定义模型有独立的凭据,不参与账号切换。 */
export function liveSessions(providerId: SubscriptionProvider): LiveSession[] {
  const live = new Map<string, LiveSession>();
  // ACP: session-life says which sessions have a run; the runtime summary says only whether it is busy.
  const summaries = acpAgentStatusBridge.current();
  // A side chat runs the same harness on the same config root as its session: it stops too.
  for (const { sessionId, parentId } of sessionLife().running()) {
    const recordId = parentId ?? sessionId;
    const row = db.select({ projectId: sessions.projectId, provider: sessions.provider, config: sessions.config }).from(sessions).where(eq(sessions.id, recordId)).get();
    if (!row) throw new Error(`subscription switch: running session ${recordId} has no row`);
    if (row.provider !== providerId || customModelRefFromOption(row.config?.model)) continue;
    live.set(sessionId, { projectId: row.projectId, sessionId, busy: acpBusy(summaries.get(sessionId)), acp: true });
  }
  for (const pty of ptySessionRegistry.listActiveSessions()) {
    if (pty.metadata?.providerId !== providerId) continue;
    const parsed = parsePtySessionId(pty.ptySessionId);
    if (!parsed) continue;
    const row = db.select({ status: sessions.agentStatus, config: sessions.config }).from(sessions).where(eq(sessions.id, parsed.leafId)).get();
    if (customModelRefFromOption(row?.config?.model)) continue;
    const status = row?.status;
    live.set(parsed.leafId, { projectId: parsed.projectId, sessionId: parsed.leafId, busy: status === 'working' || status === 'needs_user', acp: false });
  }
  return [...live.values()];
}

/** 停不下来先别放弃:`stop_pending` 是进程收到信号还没退,再等一轮。别的失败照抛。 */
export async function stopForSwitch(session: LiveSession): Promise<boolean> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await stopExactSessionpageSession({ ...session, reason: 'version-switch' });
    } catch (error) {
      const pending = typeof error === 'object' && error !== null && 'code' in error && error.code === 'stop_pending';
      if (!pending || attempt >= STOP_ATTEMPTS) throw error;
    }
  }
}

/** Migration reuses the same busy guard and stops idle processes before touching credentials. */
export async function prepareSubscriptionMigration(providerId: string): Promise<void> {
  const live = liveSessions(providerId);
  const busy = live.filter((session) => session.busy).length;
  if (busy) throw new SubscriptionSessionsBusyError(providerId, busy);
  for (const session of live) await stopForSwitch(session);
}
