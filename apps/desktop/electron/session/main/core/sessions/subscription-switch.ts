import { customModelRefFromOption, subscriptionModelRefFromOption } from '@gugu/session-core/models/custom-model';
import { and, eq } from 'drizzle-orm';
import { assertHarnessConnectionSelectable, selectHarnessConnection } from '@main/core/agents/harness-connections';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { events } from '@main/lib/events';
import { log } from '@main/lib/logger';
import { sessionReclaimedChannel } from '@shared/core/sessions/provisionEvents';
import { subscriptionSwitchProgressChannel } from '@shared/core/sessions/subscriptionSwitchEvents';
import { SubscriptionSessionsBusyError } from './subscription-sessions-busy';
import { sessionLife } from './session-life';
import { runtimeForksOf } from './session-life-forks';
import { liveSessions, stopForSwitch, type LiveSession, type SubscriptionProvider } from './subscription-migration';

/**
 * 切换默认订阅(#26,照 cockpit-tools「切号后重启客户端」;API Key 连接的家同一条,#2507):
 *
 * 1. 有会话正在干活就先不切 —— 停掉它会丢掉这一轮;用户看过提示仍要切(`stopBusySessions`)就连它们一起关掉。
 *    额度用完正是要切号的时候,这时手上的回合本来也跑不下去,所以拒绝必须带着一键关掉的出路;
 * 2. 先停掉其余在跑的会话，下一次启动读取新选择。Codex 的凭据留在各账号目录，
 *    Claude 的旧进程仍需要先退出，避免它刷新时覆盖共享目录里的新登录。
 * 3. 停掉的会话放回「重启之后还没打开过」的样子,下一条消息用新订阅接着原对话跑。
 */
export async function switchSubscription(
  providerId: SubscriptionProvider,
  connectionId: string,
  nativeEnv: Record<string, string | undefined>,
  options: { stopBusySessions?: boolean } = {}
): Promise<void> {
  const live = liveSessions(providerId);
  const busy = live.filter((session) => session.busy).length;
  if (busy > 0 && !options.stopBusySessions) throw new SubscriptionSessionsBusyError(providerId, busy);
  // 换不成(连接没了、登录没存、Codex 凭据不在文件里)就在停会话之前报出来。
  await assertHarnessConnectionSelectable(providerId, connectionId, { nativeEnv });
  const stopped: LiveSession[] = [];
  const progress = (closed: number) => {
    if (live.length > 0) events.emit(subscriptionSwitchProgressChannel, { providerId, closed, total: live.length });
  };
  const acp = live.filter((session) => session.acp);
  const terminals = live.filter((session) => !session.acp);
  // Every session-life session on this provider is held, resting ones too: a delivery in the middle of the swap
  // must not start one on half-swapped credentials.
  const parents = db.select({ id: sessions.id, config: sessions.config }).from(sessions).where(and(eq(sessions.runtime, 'acp'), eq(sessions.provider, providerId))).all().filter((row) => !customModelRefFromOption(row.config?.model) && !subscriptionModelRefFromOption(row.config?.model)).map((row) => row.id);
  const held = [...parents, ...parents.flatMap((id) => runtimeForksOf(id))];
  try {
    progress(0);
    // ACP sessions (side chats too) are held through the swap by session-life's sign-out window, scoped to them: none
    // restarts on the old credentials, and the ones with queued input start on the new ones once it closes (v3.2).
    await sessionLife().rotate(held, async () => {
      stopped.push(...acp);
      progress(acp.length);
      for (const [index, session] of terminals.entries()) {
        if (await stopForSwitch(session)) stopped.push(session);
        progress(acp.length + index + 1);
      }
      await selectHarnessConnection(providerId, connectionId, { nativeEnv });
    });
  } finally {
    for (const session of stopped) events.emit(sessionReclaimedChannel, { projectId: session.projectId, sessionId: session.sessionId });
    if (stopped.length > 0) {
      log.warn('subscription switch: restarted running sessions', { providerId, count: stopped.length, busy, connectionId });
    }
  }
}
