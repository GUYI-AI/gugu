import { runInAction } from 'mobx';
import type { HistoryPage, TranscriptTurn } from '@gugu/session-core/acp';
import type { AcpLiveSession } from '@renderer/lib/acp/acp-live-session';
import { readRetryDelay } from '@/components/session-watch/read-retry';
import { rpcErrorCode } from '@/components/session-watch/session-stream';
import { log } from '@renderer/utils/logger';
import { resultError } from './acp-load-error';
import type { AcpChatStore } from './acp-chat-store';
import { sideChatOwnTurns } from './history-composition';

/**
 * `AcpChatStore`'s history window: a side chat's pages of its runtime's history (the page read when it attaches, the
 * older pages a reader scrolls to, each change merged by cursor, and the in-place rebuild after an oversized change),
 * and paging back through the timeline. The store keeps a same-named delegate for each exported function here, so
 * `this` and every caller are what they were.
 */
type HistoryHost = Pick<AcpChatStore,
  | 'session' | 'sessionId' | 'canLoadOlderHistory'
  | '_history' | '_disposed' | '_transcriptReleased' | '_historyGeneration' | '_loadingOlder'
  | '_runtimeTurns' | '_runtimeCursor' | '_runtimeCount' | '_runtimeWindowStartSeq' | '_olderHistoryTurns' | '_olderCursor'>;

/** A side chat's runtime page, read when it attaches or after a revert, becomes the whole of its history. */
export function takeRuntimePage(store: HistoryHost, page: HistoryPage): void {
  store._runtimeTurns = page.turns;
  store._runtimeCursor = page.cursor;
  store._runtimeCount = page.count;
  store._runtimeWindowStartSeq = page.turns.at(0)?.seq ?? 0;
  store._olderHistoryTurns = [];
  store._olderCursor = page.nextCursor;
}

/** A short first page cannot scroll away and reach the top again. Give that read one retry while still shared. */
async function olderTimelinePage(store: HistoryHost, feed: NonNullable<HistoryHost['_history']>, generation: number, until?: string) {
  try {
    return await feed.older(until);
  } catch (error) {
    const delay = readRetryDelay({ code: rpcErrorCode(error), attempt: 1 });
    if (until !== undefined || delay === null) throw error;
    await new Promise<void>(resolve => setTimeout(resolve, delay));
    if (store._disposed || store._transcriptReleased || generation !== store._historyGeneration || !store.canLoadOlderHistory) return [];
    return feed.older();
  }
}

/**
 * 往上翻一页(#5381),返回**这一页**由旧到新的回合。时间线读到的页由它自己画上;侧边聊天的那页交给视图
 * `loadOlder()` 去 prepend(它会把滚动位置钉住),同时留在 store 里参与下一次合成。
 *
 * ⚠️ 翻不动**不是错误**:到顶是常态,一条短会话第一次滚到顶就该安静地什么都不做,
 * ❌ 不弹 toast。真出错(线断了、记录读不了)也只记一行日志并停在原地 ——
 * spec `session-history-replay`:「会话能用 > 历史完整」,翻不到旧消息不该升级成一个坏掉的会话。
 */
export async function loadOlderHistory(store: HistoryHost, until?: string): Promise<TranscriptTurn[]> {
  if (store._loadingOlder || store._disposed || !store.canLoadOlderHistory) return [];
  const generation = store._historyGeneration;
  store._loadingOlder = true;
  try {
    if (store._history) return await olderTimelinePage(store, store._history, generation, until);
    const page = await runtimeOlderPage(store, store._olderCursor as number);
    return runInAction(() => {
      if (!page || store._disposed || generation !== store._historyGeneration) return [];
      store._olderCursor = page.nextCursor;
      if (page.turns.length > 0) {
        store._olderHistoryTurns = [...page.turns, ...store._olderHistoryTurns];
      }
      return sideChatOwnTurns(page.turns);
    });
  } catch (error) {
    log.warn('failed to load older session history', { sessionId: store.sessionId, error });
    return [];
  } finally {
    store._loadingOlder = false;
  }
}

async function runtimeOlderPage(store: HistoryHost, before: number): Promise<HistoryPage | null> {
  const session = store.session;
  if (!session) return null;
  const history = await session.getHistory(before, 100);
  return history.success ? history.data : null;
}

/**
 * #2493 引擎还是同一代、只是这段改动一包装不下(子智能体每走一步都改派它的那一轮,那一轮裁完仍有几 MB,
 * 超过单包上限),它回了 `reset`。作废的只是改动游标,❌ 不是会话:活会话照挂着 —— 权限档位、强度、
 * 上下文读数、后台任务那一行都读它。从前这里整条重挂(`reattachAfterHostReload` 先把 `session` 置空),
 * 子智能体每走一步,输入框和后台那一行就跟着闪一下(owner 11-11 实拍,0.3~0.6 秒一次)。
 *
 * 这里只把侧边聊天的历史对回来:从同一个 live session 分页重建已显示的窗口(#3167),也不拆 live。
 * 读到的是旧状态(另一次对账已经走到更新的游标、会话换了、转录放掉了)就什么都不改。
 * @returns `unsupported`:重读时发现运行时已经换代,需要重新附着。
 */
export async function resyncHistoryInPlace(store: HistoryHost, session: AcpLiveSession): Promise<'applied' | 'unsupported' | 'stale'> {
  const asked = store._runtimeCursor;
  const generation = store._historyGeneration;
  const stale = () => store._disposed || generation !== store._historyGeneration
    || store.session !== session || store._transcriptReleased;
  const head = await session.getHistory(undefined, 100);
  if (!head.success) throw resultError(head.error);
  if (stale()) return 'stale';
  if (asked && (asked.epoch !== head.data.cursor.epoch || asked.seq > head.data.cursor.seq)) return 'unsupported';
  return resyncRuntimeHistoryWindow(store, session, head.data, stale);
}

/** Re-read only the displayed runtime window. History invalidation does not revoke a healthy live handle. */
async function resyncRuntimeHistoryWindow(
  store: HistoryHost,
  session: AcpLiveSession,
  head: HistoryPage,
  stale: () => boolean,
): Promise<'applied' | 'unsupported' | 'stale'> {
  const loadedFloor = () => {
    const older = sideChatOwnTurns(store._olderHistoryTurns).at(0)?.seq;
    const runtime = sideChatOwnTurns(store._runtimeTurns).at(0)?.seq;
    return older === undefined ? runtime : runtime === undefined ? older : Math.min(older, runtime);
  };
  let floor: number | undefined;
  const rebuilt = new Map<number, TranscriptTurn>();
  let page = head;
  for (;;) {
    // A person can page farther back while this read is in flight. Include that newly displayed range too.
    const now = loadedFloor();
    if (now !== undefined) floor = floor === undefined ? now : Math.min(floor, now);
    for (const turn of page.turns) rebuilt.set(turn.seq, turn);
    const oldest = page.turns.at(0)?.seq;
    if (floor === undefined || oldest === undefined || oldest <= floor || page.nextCursor === null) break;
    const before = page.nextCursor;
    const older = await session.getHistory(before, 100);
    if (!older.success) throw resultError(older.error);
    if (stale()) return 'stale';
    if (!validOlderPage(older.data, head.cursor, before)) return 'unsupported';
    page = older.data;
  }
  if (stale()) return 'stale';
  const current = store._runtimeCursor;
  if (current && (current.epoch !== head.cursor.epoch || current.seq > head.cursor.seq)) return 'stale';
  const turns = [...rebuilt.values()].filter(turn => floor === undefined || turn.seq >= floor).sort((a, b) => a.seq - b.seq);
  runInAction(() => {
    const first = turns.at(0)?.seq;
    const hasOlder = page.nextCursor !== null || (first !== undefined && [...rebuilt.keys()].some(seq => seq < first));
    store._runtimeWindowStartSeq = first ?? 0;
    store._runtimeTurns = turns;
    store._runtimeCursor = head.cursor;
    store._runtimeCount = head.count;
    store._olderHistoryTurns = [];
    store._olderCursor = first !== undefined && hasOlder ? first : null;
  });
  return 'applied';
}

function validOlderPage(page: HistoryPage, head: HistoryPage['cursor'], before: number): boolean {
  if (page.cursor.epoch !== head.epoch || page.cursor.seq < head.seq) return false;
  if (page.turns.some(turn => turn.seq >= before) || (page.nextCursor !== null && page.nextCursor >= before)) {
    throw new Error('Runtime history pagination did not move backwards');
  }
  return true;
}

/**
 * 按改动游标并进侧边聊天的引擎新增 / 改过的回合(@@@history-change-cursor)。窗口之后的直接并进手里那份;更早的那一轮
 * 被改了(后台命令的终态、子智能体的进展改的是起它的那一轮),换掉往上翻出来的那一页里的它。
 * @returns 读失败时的那个结果(调用方弹错),成功为 null。
 */
export async function mergeRuntimeChanges(
  store: HistoryHost,
  session: AcpLiveSession,
  generation: number,
): Promise<{ error: unknown } | { reset: true; sameRun: boolean } | null> {
  const asked = store._runtimeCursor;
  const changes = await session.getHistory(undefined, 100, asked ?? undefined);
  if (!changes.success) return { error: changes.error };
  if (generation !== store._historyGeneration) return null;
  // `sameRun`: the runtime kept its epoch and is not behind the cursor, so the reset only means the
  // changes did not fit one page (#2493). A different epoch is a restarted runtime.
  if (changes.data.reset) {
    const head = changes.data.cursor;
    return { reset: true, sameRun: asked !== null && asked.epoch === head.epoch && asked.seq <= head.seq };
  }
  const floor = store._runtimeWindowStartSeq;
  const bySeq = new Map(store._runtimeTurns.map((turn) => [turn.seq, turn]));
  const olderRevised = new Map<number, TranscriptTurn>();
  for (const turn of changes.data.turns) {
    if (turn.seq >= floor) bySeq.set(turn.seq, turn);
    else olderRevised.set(turn.seq, turn);
  }
  // 回合数变少 = 有回合被拿掉了(回退、分叉):手里比它多出来的那几轮不再画。
  if (changes.data.count < store._runtimeCount) {
    for (const seq of [...bySeq.keys()]) if (seq >= changes.data.count) bySeq.delete(seq);
  }
  // Concurrent commit/child reconciliations can finish in reverse order. A stale count is
  // not a revert: keep the newer turns and cursor already applied by the other request.
  if (store._runtimeCursor && store._runtimeCursor.epoch === changes.data.cursor.epoch && store._runtimeCursor.seq > changes.data.cursor.seq) return null;
  runInAction(() => {
    store._runtimeTurns = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
    store._runtimeCursor = changes.data.cursor;
    store._runtimeCount = changes.data.count;
    if (olderRevised.size > 0) store._olderHistoryTurns = store._olderHistoryTurns.map((turn) => olderRevised.get(turn.seq) ?? turn);
  });
  return null;
}
