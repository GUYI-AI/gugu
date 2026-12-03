import type { AcpRuntimeStartInput } from '@gugu/session-core/acp';
import { log } from '@main/lib/logger';
import { sessionRecordHarnessForProvider } from '@main/core/session-timeline/locate';

export type ResumeHistoryFacts = Pick<AcpRuntimeStartInput, 'replayHistory' | 'recordedDeliveryIds' | 'turnIndexBase' | 'sessionContextSent'>;

type Deps = {
  recordedDeliveryIds?: (conversationId: string) => Promise<string[] | null>;
  turnIndexBase?: (conversationId: string) => Promise<number>;
  sessionContextSent?: (conversationId: string, providerSessionId: string) => string | undefined;
};

/**
 * #980 接回一条已有会话时,要不要让 agent 把历史重放一遍。
 *
 * 宿主读得懂这家的记录 ⇒ **不重放**:会话页的历史以 agent 自己的记录为准,重放回来的东西本来就会被丢掉;
 * 重放本身在长会话上是几分钟的独占。重放顺带供给的两样事实改由宿主自己给:
 * - 补投去重要的「agent 收到过哪些投递」—— 记录里用户消息带的投递 id,从会话的时间线读(`recordedDeliveryIds`);
 * - 回合序号接着日志里出现过的数(`journalTurnIndexBase`),❌ 从 0 数撞上上一次运行留下、日志里记着的同名回合。
 *
 * 记录这次读不出来(没有、读失败)⇒ 照旧重放:那是 agent 自己那份历史唯一还拿得到的路。
 * 判据是宿主读不读得懂这家的记录,❌ 不是这家适配器肯不肯不重放:只会 `session/load` 的(CodeBuddy)照样重放,
 * 运行时把那份重放只当作它把自己恢复起来(`@@@replay-is-history`)。新开、分叉(换计费路的分叉除外)、还没有
 * provider 会话的不是「接回」,几格都不带。
 * 这条 agent 会话上次送过的会话级背景(`sessionContextSent`,宿主随回执记下)不论读不读得懂记录都带上:同一段不再送。
 * 读不了记录的那几家也带上回合序号:适配器只声明了 `session/resume` 时运行时不会有重放,回合从日志尾接着数
 * (用不用由运行时按适配器的能力定,重放的那几家照旧从 0 数)。
 * 三格**无条件写回**(缺席也写成 undefined):它们只由宿主给,渲染进程递来的同名字段不许穿过。
 */
export async function resumeHistoryFacts(input: AcpRuntimeStartInput, deps: Deps): Promise<ResumeHistoryFacts> {
  const none: ResumeHistoryFacts = { replayHistory: undefined, recordedDeliveryIds: undefined, turnIndexBase: undefined, sessionContextSent: undefined };
  // 换计费路的分叉(`forkKeepsAgent`)续的仍是这条会话:分叉出来的原生会话带着同一份历史,宿主的记录与回合序号照旧算数。
  if (!input.providerSessionId || (input.forkFromProviderSessionId && !input.forkKeepsAgent)) return none;
  const readTurnIndexBase = deps.turnIndexBase
    ?? (async (id: string) => (await import('@main/core/sessions/session-journal')).journalTurnIndexBase(id));
  const readContextSent = deps.sessionContextSent
    ?? (await import('@main/core/sessions/native-prompt-receipts')).sessionContextSent;
  const sessionContextSent = readContextSent(input.sessionId, input.providerSessionId);
  if (!sessionRecordHarnessForProvider(input.providerId)) {
    try {
      return { ...none, turnIndexBase: await readTurnIndexBase(input.sessionId), sessionContextSent };
    } catch (error) {
      log.warn('[acp-start] turn index base unavailable', { sessionId: input.sessionId, error: String(error) });
      return { ...none, sessionContextSent };
    }
  }
  const readDeliveries = deps.recordedDeliveryIds
    ?? (async (id: string) => (await import('@main/core/sessions/recorded-deliveries')).recordedDeliveryIds(id));
  try {
    const [recordedDeliveryIds, turnIndexBase] = await Promise.all([
      readDeliveries(input.sessionId),
      readTurnIndexBase(input.sessionId),
    ]);
    if (recordedDeliveryIds === null) {
      log.warn('[acp-start] record unreadable; resuming with replay', { sessionId: input.sessionId });
      return { ...none, sessionContextSent };
    }
    return { replayHistory: false, recordedDeliveryIds, turnIndexBase, sessionContextSent };
  } catch (error) {
    // 回合从哪接着数都定不下来时,不重放就可能撞号 ⇒ 这一次照旧重放:慢,但对。
    log.warn('[acp-start] resume facts unavailable; resuming with replay', { sessionId: input.sessionId, error: String(error) });
    return { ...none, sessionContextSent };
  }
}
