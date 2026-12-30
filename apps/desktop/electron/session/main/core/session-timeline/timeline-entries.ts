import { timelineFailure } from './timeline-failure';
import { type SessionInputAdmission } from '@gugu/core/shared/sessionInputAdmission';
import { followSessionIndex } from '../session-index/session-index';
import {
  type SessionTimeline,
} from '@gugu/session-core/session-record';
import { mapSessionRowToSession } from '@main/core/sessions/utils';
import { type SessionRow } from '@main/db/schema';
import { log } from '@main/lib/logger';
import {
  dropTimelineArchive,
} from './archive-store';
import { ensureJournal, journalHasTurns, journalLocator, onJournalWritten } from '../sessions/session-journal';
import { startJournalFill } from '../sessions/journal-fill';
import { creationMessageId } from '@shared/core/sessions/session-life';
import { createStandInTimeline } from './stand-in-timeline';
import { sessionLife } from '@main/core/sessions/session-life';
import { attachInteractive } from './live-feed';
import { convertJournalOnce } from './convert-journals';
import { foldedIndexSources, timelineFactory } from './record-timeline';
import { entries, type TimelineEntry } from './timeline-entry-cache';
import { opensOnJournal, locateRow, readSessionRow, remoteAnswerFor, timelineRecords } from './session-rows';
import { summaryRuntime } from '../sessions/session-row-readers';
import { withTimeout } from '../../lib/timeout';
import type { TranscriptTurn } from '@gugu/session-core/acp/client';

/**
 * 宿主侧会话时间线服务。
 *
 * 一条会话一个 timeline 实例，**按 conversationId 缓存并引用计数**：桌面渲染层和手机看的是
 * 同一份（同一个 epoch、同一份结算），❌ 不是各开一份各读一遍文件 —— 两份实例意味着两个游标世代，
 * 而「谁先答谁生效」的 CAS 只在同一个实例里成立。没人订阅之后不立刻拆：一次刷新、一次切页
 * 都会把引用降到 0 再升回来，立刻拆 = 每次都整份重读。
 *
 * 一份 timeline 的内容 = 记录(`record-timeline.ts`)+ journal + 运行时状态(`live-feed.ts`);这个文件只管缓存与引用计数。
 */

export { entries } from './timeline-entry-cache';
export type { TimelineEntry } from './timeline-entry-cache';

/**
 * How long an entry nobody reads stays open. Its other cost: a timeline opened again is a new instance with a new
 * `RecordCursor.epoch` (`defaultNewEpoch` in session-core `timeline.ts`), so every reader then gets a whole snapshot,
 * not the turns after its cursor. A shorter time saves memory and costs a full resend on each reopen.
 */
const IDLE_DISPOSE_MS = 60_000;

// A session holding a turn for what its record may lack keeps its timeline open until the fold settles it (`@@@journal-fill`).
startJournalFill({ acquire: (sessionId) => acquire(sessionId), release: (entry) => release(entry) });

// An open timeline reads its journal on when the host wrote it, never on a clock.
onJournalWritten((conversationId) => {
  const entry = entries.get(conversationId);
  if (!entry) return;
  entry.timeline.catchUp().catch((error: unknown) => log.warn('sessionTimeline: journal catch-up failed', { conversationId, error: String(error) }));
});

/** `foldProcess`: not the record's failure, the fold process went while this was asked of it (`foldProcessEnd`). */
export type SessionTimelineFailure = { code: string; message: string; admission?: SessionInputAdmission; foldProcess?: FoldProcessEnd };
export type SessionTimelineResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: SessionTimelineFailure };

export function fail<T>(code: string, message: string): SessionTimelineResult<T> {
  return timelineFailure(code, message);
}

const opening = new Map<string, Promise<TimelineEntry>>();
/** 每次整体重置（`beginEntriesReset`）+1 —— 用来认出「开到一半、服务已经重置过」的那些 timeline。不是记录的 epoch，也不是 turn store 的 generation。 */
let resetCount = 0;

/** How a failed record source reaches the subscriptions reading it; `subscriptions.ts` registers it (it imports this file, not the other way). */
let recordFailed: (conversationId: string, error: unknown, entry: TimelineEntry | undefined) => void = () => {};
export function onRecordSourceFailed(handler: typeof recordFailed): void {
  recordFailed = handler;
}

// ─── timeline 缓存 ──────────────────────────────────────────────────────────

/** Settles once its fold wrote all it will; a failed close is the caller's (`closeEntry`). */
function closeTimeline(entry: TimelineEntry): Promise<void> {
  entry.disposed = true;
  try {
    entry.pendingWatch?.dispose();
  } catch (error) {
    log.warn('sessionTimeline: pending-permission watch dispose failed', {
      conversationId: entry.conversationId,
      error: String(error),
    });
  }
  entry.pendingWatch = null;
  entry.stopIndex?.();
  entry.stopLive?.();
  return entry.timeline.dispose();
}

/** Closed without waiting: a close that fails is said here, for every caller that lets go of it. */
function disposeEntry(entry: TimelineEntry): void {
  closeTimeline(entry).catch((error: unknown) => {
    log.warn('sessionTimeline: closing a timeline failed', { conversationId: entry.conversationId, error: String(error) });
  });
}

function scheduleIdleDispose(entry: TimelineEntry): void {
  if (entry.idleTimer) clearTimeout(entry.idleTimer);
  entry.idleTimer = setTimeout(() => {
    if (entry.refs > 0) return;
    if (entries.get(entry.conversationId) === entry) entries.delete(entry.conversationId);
    try {
      disposeEntry(entry);
    } catch (error) {
      log.warn('sessionTimeline: dispose failed', {
        conversationId: entry.conversationId,
        error: String(error),
      });
    }
  }, IDLE_DISPOSE_MS);
  // 空闲拆除不该拖住进程退出。
  entry.idleTimer.unref?.();
}

/** The record file a pty session's row names (`config.nativeRecord`), for the agent session it is on now. */
function knownRecordPath(row: SessionRow): string | undefined {
  const providerSessionId = row.providerSessionId?.trim();
  return row.config?.nativeRecord?.providerSessionId === providerSessionId ? row.config?.nativeRecord?.path : undefined;
}

// Compared with what the row named when the entry opened, not with where the locator looked: a Codex locator names no
// file when the row's file is not one it reads. An ACP timeline follows no row: its journal names its records.
function recordMoved(cached: TimelineEntry, row: SessionRow): boolean {
  if (!cached.row) return false;
  if (cached.row.recordPath !== knownRecordPath(row)) return true;
  if (cached.row.providerSessionId === (row.providerSessionId?.trim() || null)) return false;
  const location = locateRow(row);
  return cached.row.providerSessionId !== (location.supported ? location.locator.providerSessionId : null);
}

export async function acquire(conversationId: string, { cachedOnly = false, once = false } = {}): Promise<SessionTimelineResult<TimelineEntry>> {
  const row = readSessionRow(conversationId);
  if (!row) return fail('session_not_found', `这台机器上没有会话 ${conversationId}`);
  return acquireRow(conversationId, row, cachedOnly, once);
}

export async function archivedPreview(conversationId: string) {
  const row = readSessionRow(conversationId, { includeArchived: true });
  if (!row?.archivedAt) throw new Error('session_not_archived');
  const result = await acquireRow(conversationId, row, false, true);
  if (!result.ok) throw new Error(result.error.code);
  try {
    const snapshot = await result.value.timeline.getSnapshot({ limit: 8 });
    const messages = snapshot.turns.flatMap(turn => turn.items.flatMap(item =>
      item.kind === 'message' && (item.role === 'user' || item.role === 'assistant') && item.text.trim()
        ? [{ id: item.id, mine: item.role === 'user', text: item.text.length > 2000 ? item.text.slice(0, 2000) + '…' : item.text }] : []));
    return messages.slice(-16);
  } finally {
    release(result.value);
  }
}

async function acquireRow(conversationId: string, row: SessionRow, cachedOnly: boolean, once: boolean): Promise<SessionTimelineResult<TimelineEntry>> {
  let cached = entries.get(conversationId);
  // @@@record-moved - a model switch across billing routes forks the agent session onto a new record
  // (reloadEmdashSession); the cached timeline still reads the old one and would never show the next turn.
  if (cached && recordMoved(cached, row)) {
    evict(cached);
    cached = undefined;
  }
  if (cached) {
    retainCachedEntry(cached, once);
    return { ok: true, value: cached };
  }

  if (cachedOnly) return fail('timeline_unavailable', 'The session timeline is not loaded.');

  const location = locateRow(row);
  // An ACP session's journal is its turns (the record only fills in); a pty session has one once gugu sent it a turn.
  const journal = summaryRuntime(row.runtime) === 'acp' || journalHasTurns(conversationId) ? journalLocator(conversationId) : null;
  if (!location.supported && !(journal && opensOnJournal(row))) {
    // 没有记录可读也要打得开(spec session-always-openable):给一个只含第一句话的替身,
    // 为什么、怎么再试由各端按会话摘要画在转录末尾。❌ 回 record_unsupported 让它变成一行点不开的灰字。
    return { ok: true, value: standInEntry(row) };
  }
  if (!timelineFactory) {
    return fail(
      'timeline_unavailable',
      '会话记录源还没有装进宿主（setSessionTimelineFactory 未调用）'
    );
  }

  // 并发的两次 acquire 只开一份实例：两份实例 = 两个 epoch，游标当场作废。
  // ⚠️ 等待那一支同样要把拒绝收敛成 Result —— 让它抛穿过去，第二个调用方拿到的就是一个
  //    异常而不是带 code 的失败，而第一个调用方拿到的是规规矩矩的 `{ok:false}`。
  const inFlight = opening.get(conversationId);
  if (inFlight) {
    try {
      const entry = await inFlight;
      retainCachedEntry(entry, once);
      return { ok: true, value: entry };
    } catch (error) {
      return openFailure(conversationId, error);
    }
  }

  const factory = timelineFactory;
  // 开到一半被 reset 掉的那一份不许再登记（否则拆完之后又冒出来一个没人拆的实例）。
  const resetAt = resetCount;
  // 审批只有 ACP 腿有可结算的请求 id；TUI 腿的审批画在终端里，没有通道
  // （`write-bridge` 对它 fail loud）。所以这条订阅只对 ACP 腿开。
  // The journal made first, in the format the fold reads, and its v1 file converted (@@@convert-before-fold); one out of
  // reach fails the open as a read would.
  const opened: Opened = {};
  const onError = (error: unknown) => {
    if (!opened.entry && foldProcessEnd(conversationId, error)) opened.ended ??= error;
    else recordFailed(conversationId, error, opened.entry);
  };
  const promise = (journal ? ensureJournal(conversationId).then(() => convertJournalOnce(conversationId)) : Promise.resolve()).then(() => factory({ ...timelineRecords(row, location), journal, journalPrimary: summaryRuntime(row.runtime) === 'acp', conversationId, answerableQuestions: remoteAnswerFor(row),
    onError })).then((timeline) => registerOpenedTimeline(timeline, conversationId, resetAt, location, row, once, opened));
  opening.set(conversationId, promise);
  try {
    return { ok: true, value: await promise };
  } catch (error) {
    return openFailure(conversationId, error);
  } finally {
    if (opening.get(conversationId) === promise) opening.delete(conversationId);
  }
}

function retainCachedEntry(entry: TimelineEntry, once: boolean): void {
  entry.refs += 1;
  if (!once) entry.once = false;
  if (entry.idleTimer) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
  }
}

/** A timeline being opened: its entry once registered, or the fold process's end that came first (`onError`). */
type Opened = { entry?: TimelineEntry; ended?: unknown };

function registerOpenedTimeline(
  timeline: Awaited<ReturnType<NonNullable<typeof timelineFactory>>>,
  conversationId: string,
  resetAt: number,
  location: ReturnType<typeof locateRow>,
  row: SessionRow,
  once: boolean,
  opened: Opened,
): TimelineEntry {
  // Its fold is gone already: an open that failed. ❌ registered: nothing would tell its readers again.
  if (opened.ended) {
    void timeline.dispose();
    throw opened.ended;
  }
  if (resetAt !== resetCount) {
    timeline.dispose();
    throw new Error('会话时间线服务在这份记录打开的过程中被重置了');
  }
  const entry: TimelineEntry = {
    conversationId,
    timeline,
    refs: 1,
    idleTimer: null,
    pendingWatch: null,
    runtimeRequests: [],
    disposed: false,
    ...(summaryRuntime(row.runtime) === 'acp' ? {} : {
      row: { providerSessionId: location.supported ? location.locator.providerSessionId : null, ...(knownRecordPath(row) ? { recordPath: knownRecordPath(row) } : {}) },
    }),
    ...(once ? { once: true } : {}),
  };
  entries.set(conversationId, entry);
  opened.entry = entry;
  try {
    if (!row.archivedAt) attachInteractive(entry, row);
    if (!row.archivedAt) entry.stopIndex = followSessionIndex(conversationId, timeline, foldedIndexSources(row, location));
  }
  catch (error) { entries.delete(conversationId); disposeEntry(entry); throw error; }
  return entry;
}

/** 会话行上的建立时间(SQLite `CURRENT_TIMESTAMP`,UTC)→ epoch ms;读不出来 = 不知道。 */
function rowCreatedAt(row: SessionRow): number | null {
  const raw = row.createdAt?.trim();
  if (!raw) return null;
  const at = Date.parse(raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`);
  return Number.isFinite(at) ? at : null;
}

/**
 * The person's first message, said by the stand-in only while nothing else draws it. On a chat leg the creation queue
 * (`initialQueue`) becomes its first pending row at launch (`<id>:creation:0` or the id its creation surface minted), and
 * every end draws it from that row: so with a pending row the stand-in ❌ says it again. Words recorded without a creation
 * queue (a first turn with files: use-create-session-callback `filesAfterCreation`, the phone's alike) are sent afterwards
 * as an ordinary input under the same id: until an agent session exists nothing has taken them, and their sender's own
 * copy draws them. ❌ The stand-in saying them then: as a finished turn under that id, the sending page reads its first
 * turn as already run and its status line steps back (gd#2493). A terminal leg has no pending rows: its stand-in says it.
 */
function firstMessageOf(row: SessionRow): string | null {
  const session = mapSessionRowToSession(row);
  const chat = session.runtime === 'acp';
  const text = session.initialQueue?.[0]?.text ?? (chat && !session.providerSessionId ? null : session.firstUtterance) ?? null;
  if (!text || !chat) return text;
  return sessionLife().read(row.id).pending.items.length > 0 ? null : text;
}

/**
 * A stand-in says the first message only while no pending row holds it, and it says what it read when it was made.
 * The creation turns become pending rows at launch, which can come after a viewer opened the stand-in: then the stand-in
 * still carries the message the pending row now draws too. True when a stand-in made now would say something else.
 */
export function standInOutdated(entry: TimelineEntry, row: SessionRow): boolean {
  return !!entry.standIn && entry.standIn.firstMessage !== firstMessageOf(row);
}

function standInEntry(row: SessionRow): TimelineEntry {
  const firstMessage = firstMessageOf(row);
  return {
    conversationId: row.id,
    timeline: createStandInTimeline({
      sessionId: row.id,
      firstMessage,
      // The same id this message has everywhere else, so a viewer drawing it already cannot draw it twice.
      firstMessageId: creationMessageId(mapSessionRowToSession(row), 0),
      createdAt: rowCreatedAt(row),
    }),
    refs: 1,
    idleTimer: null,
    pendingWatch: null,
    runtimeRequests: [],
    disposed: false,
    standIn: { firstMessage },
  };
}

/** `resetSessionTimelineService`, before the subscriptions go. */
export function beginEntriesReset(): void {
  // 存档跟着一起作废:重置意味着「这一层记的东西可能都不作数了」,
  // 留着一份自称还对得上的存档,下次开会话就会拿它去续一段不存在的历史。
  for (const id of entries.keys()) void dropTimelineArchive(id);
  resetCount += 1;
  opening.clear();
}

/** `resetSessionTimelineService`, after the subscriptions went. */
export function disposeAllEntries(): void {
  for (const entry of [...entries.values()]) {
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    entries.delete(entry.conversationId);
    try {
      disposeEntry(entry);
    } catch {
      // 收尾路径：拆一个实例失败不该拦住拆别的。
    }
  }
}

function openFailure<T>(conversationId: string, error: unknown): SessionTimelineResult<T> {
  // 「记录不在这台机器上」与「记录在但读不动」是两件事：前者用户能自己判断（会话是在别处跑的），
  // 后者是本机故障。合成一个 code 就把这条判断从用户手里拿走了。
  // A journal behind a link whose disk is not connected: the reader says where it is (its message is that link), and
  // that a retry, not a wait, brings it back (it is not read again by itself).
  if ((error as Error)?.name === 'JournalUnreachableError') {
    log.warn('sessionTimeline: a journal cannot be reached', { error: (error as Error).message });
    return fail('journal_unreachable', (error as { link?: string }).link ?? (error as Error).message);
  }
  const code =
    (error as Error)?.name === 'SessionRecordNotFoundError' ? 'record_not_found' : 'record_unreadable';
  const ended = foldProcessEnd(conversationId, error);
  return { ok: false, error: { code, message: (error as Error)?.message ?? String(error), ...(ended ? { foldProcess: ended } : {}) } };
}

/**
 * The fold process ended (`FoldProcessError`), and whether this session may be why: it was read then, or nobody is known
 * to have been. Null: another failure. By name: loading `fold-client.ts` here would load what it starts a process with.
 */
export type FoldProcessEnd = { mayBeWhy: boolean };
export function foldProcessEnd(conversationId: string, error: unknown): FoldProcessEnd | null {
  if ((error as Error)?.name !== 'FoldProcessError') return null;
  const reading = (error as { reading?: readonly string[] }).reading ?? [];
  return { mayBeWhy: reading.length === 0 || reading.includes(conversationId) };
}

/**
 * What a viewer reads (snapshot, catch-up, subscription). A record its agent has not written yet (`record_not_found`) is
 * no failure to a viewer: it gets the stand-in, which says the first message. `waiting` is the one file to wait for: the
 * record the harness reported itself (`nativeRecord`, @@@record-arrival); a subscription follows it the moment it is
 * written. A harness that reported none gives none: the subscription follows its session row's changes as before.
 * Writers keep `acquire`: they act on the record itself.
 */
export async function acquireForReader(conversationId: string, options: { cachedOnly?: boolean; once?: boolean } = {}): Promise<SessionTimelineResult<TimelineEntry> & { notWritten?: true; waiting?: string }> {
  const acquired = await acquire(conversationId, options);
  if (acquired.ok || acquired.error.code !== 'record_not_found') return acquired;
  const standIn = standInFor(conversationId);
  if (!standIn.ok) return standIn;
  const row = readSessionRow(conversationId);
  const reported = row?.config?.nativeRecord?.providerSessionId === row?.providerSessionId ? row?.config?.nativeRecord?.path : undefined;
  return { ...standIn, notWritten: true, ...(reported ? { waiting: reported } : {}) };
}

/** A stand-in made now (`standInOutdated` says when one made earlier no longer says the same). */
function standInFor(conversationId: string): SessionTimelineResult<TimelineEntry> {
  const row = readSessionRow(conversationId);
  return row ? { ok: true, value: standInEntry(row) } : fail('session_not_found', `这台机器上没有会话 ${conversationId}`);
}

export function evict(entry: TimelineEntry): void {
  forget(entry);
  if (entry.refs <= 0) disposeEntry(entry);
}

function forget(entry: TimelineEntry): void {
  // Only this entry: one opened after it (after a reset) holds the id now and stays.
  if (entries.get(entry.conversationId) === entry) entries.delete(entry.conversationId);
  entry.evicted = true;
  if (entry.idleTimer) clearTimeout(entry.idleTimer);
  entry.idleTimer = null;
}

/**
 * The session's open timeline closed now, held or not, once its fold wrote all it will (`restartSession`, before the
 * session's archive goes). Its readers follow the next one (`subscriptions.ts`); their release finds it disposed.
 */
export async function closeEntry(conversationId: string): Promise<void> {
  const entry = entries.get(conversationId);
  if (!entry) return;
  forget(entry);
  if (!entry.disposed) await closeTimeline(entry);
}

export function release(entry: TimelineEntry): void {
  // Disposed already (a reset disposed every entry while it was held): nothing is left to let go of.
  if (entry.disposed) return;
  entry.refs -= 1;
  if (entry.evicted) {
    if (entry.refs <= 0 && !entry.disposed) disposeEntry(entry);
    return;
  }
  if (entry.standIn) {
    if (entry.refs <= 0 && !entry.disposed) {
      entry.disposed = true;
      void entry.timeline.dispose();
    }
    return;
  }
  if (entry.refs > 0) return;
  entry.refs = 0;
  if (entry.once) { evict(entry); return; }
  scheduleIdleDispose(entry);
}

export async function withTimeline<T>(
  conversationId: string,
  use: (timeline: SessionTimeline) => T | Promise<T>,
  options?: { cachedOnly?: boolean; reader?: boolean; once?: boolean },
): Promise<SessionTimelineResult<T>> {
  const acquired = await (options?.reader ? acquireForReader : acquire)(conversationId, options);
  if (!acquired.ok) return acquired;
  try {
    return { ok: true, value: await use(acquired.value.timeline) };
  } catch (error) {
    return fail('timeline_failed', (error as Error)?.message ?? String(error));
  } finally {
    release(acquired.value);
  }
}

/**
 * The newest turns for one read of the host's own, the running one among them. An ACP session's running turn is its
 * runtime's, not its record's: a timeline opened just now has it once the first reading is in (`liveRead`). A runtime
 * that does not answer within `liveWaitMs` is not waited for: what the record holds is read. A terminal session's running
 * turn is in its record, so there is nothing to wait for. A timeline opened only for this closes with it.
 */
export async function readNewestTurns(conversationId: string, { limit, liveWaitMs }: { limit: number; liveWaitMs: number }): Promise<SessionTimelineResult<readonly TranscriptTurn[]>> {
  const acquired = await acquire(conversationId, { once: true });
  if (!acquired.ok) return acquired;
  const entry = acquired.value;
  try {
    if (entry.liveRead) await withTimeout(entry.liveRead, liveWaitMs).catch((error: unknown) => {
      log.warn('sessionTimeline: the live runtime has not answered; reading what the record holds', { conversationId, error: String(error) });
    });
    return { ok: true, value: (await entry.timeline.getSnapshot({ limit })).turns };
  } finally {
    release(entry);
  }
}
