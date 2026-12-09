import { resolveConversationMessageReference } from '@gugu/session-core/session-record/source-reference';
import type {
  RecordCursor,
  SessionTimeline,
  TimelineAfterResult,
  TimelineSnapshot,
} from '@gugu/session-core/session-record';
import type { TranscriptTurn } from '@gugu/session-core/acp/client';

/**
 * #6264 一条**没有记录可读**的会话的时间线替身:agent 没真正开出会话(建的时候没起来),
 * 或者这一家的记录还没接。spec session-always-openable:这种会话也必须打得开 —— 从前这里直接报
 * `record_unsupported`,于是桌面侧栏把它画成一行点不开的灰字,手机上也进不去。
 *
 * 替身只有一样东西:**这个人发出去的第一句话**(会话上还记着,带附件的路径 mention 一并在里面)。
 * 为什么没起来、怎么再试,由各端按会话摘要里的原因码画成转录末尾的一行(那一行随状态走,❌ 进记录)。
 *
 * 替身自己不问真记录有没有出现:真记录一写出来,订阅就跟过去(`subscriptions.ts`,@@@record-arrival),
 * 推给读者一份换了世代的整份快照。❌ 不把替身和真记录拼成一份。
 */
const STAND_IN_EPOCH_PREFIX = 'stand-in:';

type StandInTimelineInput = {
  sessionId: string;
  /** 第一句话;没有(存量空壳)就是空转录。 */
  firstMessage: string | null;
  /**
   * 这一句在别处用的那个 id(`creationMessageId`)。替身和宿主的首轮行、以及会话页从发送那一刻画的那条,
   * 说的是**同一条消息**,所以必须是同一个 id —— ❌ 替身另起一个 `<turnId>-user`:两个 id 对不上,
   * 按 id 归并的那几处全都匹配不上,同一句就会同时画两份(gd#2304:冷启动时并存最久 7.3 秒)。
   */
  firstMessageId: string;
  /** 会话行上的创建时间(epoch ms);拿不到就不标时间(缺席 = 不知道,❌ 冒充「现在」)。 */
  createdAt: number | null;
};

function standInTurns(input: Pick<StandInTimelineInput, 'sessionId' | 'firstMessage' | 'firstMessageId' | 'createdAt'>): TranscriptTurn[] {
  const text = input.firstMessage?.trim();
  if (!text) return [];
  const turnId = `stand-in-${input.sessionId}`;
  return [
    {
      id: turnId,
      seq: 0,
      initiator: 'user',
      ...(input.createdAt !== null ? { startedAt: input.createdAt } : {}),
      // 这一轮**已经了结**:agent 没接住它。❌ 留成没有结局的一轮 —— 那在各端读作「正在跑」
      // (「处理中…」、输入框变成停止键),而这条会话根本没开起来(#6264 走查)。
      // 用 `done` 而不是 `error`:为什么没开起来由转录末尾那一行说(带「再试一次」),
      // `error` 会再多画一行泛泛的「出错了」,同一件事说两遍。
      outcome: { kind: 'done' },
      items: [
        {
          kind: 'message',
          id: input.firstMessageId,
          seq: 0,
          role: 'user',
          text,
          ...(input.createdAt !== null ? { at: input.createdAt } : {}),
        },
      ],
    },
  ];
}

export function createStandInTimeline(input: StandInTimelineInput): SessionTimeline {
  const epoch = `${STAND_IN_EPOCH_PREFIX}${input.sessionId}`;
  const cursor: RecordCursor = { epoch, seq: 0 };
  const turns = standInTurns(input);
  const snapshot = (): TimelineSnapshot => ({ cursor, turns, settlements: [], hasOlder: false });

  return {
    epoch,
    getCursor: () => cursor,
    getSnapshot: snapshot,
    getAfter: (from) =>
      from.epoch === epoch
        ? { ok: true, batch: { from: from.seq, cursor, turns: [], removedTurnIds: [], settlements: [] } }
        : { ok: false, reset: 'epoch_changed', snapshot: snapshot() },
    getOlder: async () => ({ epoch, turns: [], hasOlder: false }),
    async getWindow(query) {
      const first = turns[0];
      if (!first) return null;
      const itemId = 'source' in query ? resolveConversationMessageReference(turns, query.source, input.sessionId)
        : query.turnId === first.id ? first.id : null;
      if (!itemId) return null;
      return { epoch, turns: 'direction' in query && query.direction ? [] : turns,
        itemId, anchorTurnId: first.id, hasOlder: false, hasNewer: false };
    },
    async *pages() { yield snapshot().turns; },
    subscribe: (from, listener: (result: TimelineAfterResult) => void) => {
      // A reader that holds nothing of this timeline gets it whole at once, as from a record's timeline.
      if (from && from.epoch !== epoch) listener({ ok: false, reset: 'epoch_changed', snapshot: snapshot() });
      return () => {};
    },
    settle: () => {
      throw new Error('这条会话还没有开出来,没有可回答的请求');
    },
    syncPendingRequests: () => undefined,
    syncQueuedPrompts: () => undefined,
    syncInserts: () => undefined,
    syncTerminals: () => {},
    syncLiveReply: () => undefined,
    syncActiveTurn: () => undefined,
    syncRuntime: () => undefined,
    catchUp: async () => undefined,
    questionOpen: () => false,
    cancelSettlement: () => undefined,
    releaseSettlement: () => undefined,
    dispose: () => {},
  };
}
