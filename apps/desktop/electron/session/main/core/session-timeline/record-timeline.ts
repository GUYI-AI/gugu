import { ptyTurnEnds, recordPtyEngineEnd } from '../sessions/pty-turn-ends';
import { sessionEngine, sessionProcess } from '../sessions/session-process';
import { nativePromptReceipt, promptTurnByNativeId, promptTurnsByReceipt } from '../sessions/native-prompt-receipts';
import {
  type RecordLineageNode,
  type SessionRecordLocator,
  type SessionTimeline,
} from '@gugu/session-core/session-record';
import { log } from '@main/lib/logger';
import { retireFlatArchive, retireFlatArchiveAgain, timelineArchiveFile, timelineTurnsDir } from './archive-store';
import { createFoldClient, type FoldClient } from './fold-client';
import type { FoldRequest } from './fold';
import type { Conversion, ConversionVerdict } from './journal-convert';
import type { SessionRow } from '@main/db/schema';
import type { IndexSources } from '../session-index/session-index';
import type { SessionRecordLocation } from './locate';
import type { RecordPlace } from './record-place';
import { indexSource, readSessionRow, remoteAnswerFor } from './session-rows';
import { ensureJournal } from '../sessions/session-journal';

/** 记录源:一条会话的记录 + journal 怎么开成 timeline(`setSessionTimelineFactory` 换实现)。 */

/**
 * 造 timeline 的口。实现归 `packages/session-core/src/session-record`（记录源 + timeline），
 * 这一层只负责「谁在看、看的是哪一条、谁答过了」。
 * 显式置 null = fail loud（`timeline_unavailable`），❌ 不返回空时间线冒充「这条会话没内容」。
 */
export type SessionTimelineFactory = (input: {
  onError?: (error: unknown) => void;
  /** The agent's record; null = it has none gugu reads, and the journal is all there is. */
  locator: SessionRecordLocator | null;
  /** Where the records an ACP session's journal names are (`placeRow`); its `locator` is null. */
  place?: RecordPlace;
  /** Gugu's journal of the session (`session-journal.ts`): an ACP session's turns; a pty session's sent turns. */
  journal?: SessionRecordLocator | null;
  /** The journal is the session's turns and the record only fills them in (an ACP session); else the record is. */
  journalPrimary?: boolean;
  conversationId: string;
  /** 记录里认出来的提问宿主能不能代答(#6798);能 ⇒ 提问结算带上整份题目。 */
  answerableQuestions?: boolean;
  parentLineage?: readonly RecordLineageNode[];
}) => Promise<SessionTimeline>;

/**
 * 默认实现走**动态 import**：那个 barrel 往下拖 node:fs 与 better-sqlite3，静态引进来
 * 会让每一个只想测服务层记账的用例都替记录源交税（也会把原生模块拖进不需要它的进程）。
 * 真开一份时间线的那一刻才加载。
 *
 * The session's record and journal are folded in the fold process (@@@one-fold, `fold-worker.ts`), and followed here
 * (`FoldFeed`): this process holds the tail the fold pushes, the runtime's turn and the live state, never the record.
 */
const defaultTimelineFactory: SessionTimelineFactory = async ({ locator, place, journal, journalPrimary, conversationId: sessionId, answerableQuestions, parentLineage, onError }) => {
  const { createFeedTimeline, createSessionRecordSource, createSessionTimeline, emptyRecordSource, readRecordImage } = await import(
    '@gugu/session-core/session-record'
  );
  const own = locator ?? journal;
  if (!own) throw new Error(`session ${sessionId}: neither a record nor a journal to read`);
  const row = readSessionRow(sessionId, { includeArchived: true });
  const pty = row && row.runtime !== 'acp';
  const hostTurnEnds = pty && locator ? ptyTurnEnds(sessionId, locator.providerSessionId) : undefined;
  const request = foldRequest({ locator, ...(place ? { place } : {}), journal: journal ?? null, sessionId, parentLineage, answerableQuestions, journalPrimary });
  let timeline: SessionTimeline;
  if (request) {
    const feed = await openFeed({ ...request, ...(hostTurnEnds ? { hostEnds: hostTurnEnds.read() } : {}) }, hostTurnEnds, onError);
    timeline = createFeedTimeline(feed, { onError, sessionId, ...(hostTurnEnds ? { hostTurnEnds } : {}), ...(answerableQuestions ? { answerableQuestions } : {}) });
  } else {
    // No place for a checkpoint (no user data directory: a test, a headless tool): folded here, its turns kept in memory.
    timeline = await createSessionTimeline(locator ? createSessionRecordSource(locator, { parentLineage }) : emptyRecordSource(own), {
      onError,
      readRecordImage,
      sessionId,
      ...(hostTurnEnds ? { hostTurnEnds } : {}),
      ...(journal ? { journal: createSessionRecordSource(journal, { tailDriver: 'external' }) } : {}),
      ...(journalPrimary && journal ? { journalPrimary: true } : {}),
      ...(answerableQuestions ? { answerableQuestions } : {}),
      hostPrompts: (digest) => nativePromptReceipt(sessionId, digest),
      promptTurns: { byReceipt: (digest) => promptTurnsByReceipt(sessionId, digest), byNativeId: (nativeId) => promptTurnByNativeId(sessionId, nativeId) },
    });
  }
  try {
    // Observe only an uncovered native turn. Reopening an ended record must not create new end facts.
    const last = (await timeline.getSnapshot({ limit: 1 })).turns.at(-1);
    if (pty && locator && last && !last.outcome && last.startedAt !== undefined
      && row.agentStatus !== 'working' && row.agentStatus !== 'needs_user' && await sessionEngine(sessionId) === 'gone') {
      const latest = readSessionRow(sessionId, { includeArchived: true });
      if (latest?.providerSessionId === locator.providerSessionId && latest.runtime !== 'acp'
        && latest.agentStatus !== 'working' && latest.agentStatus !== 'needs_user' && !sessionProcess(sessionId)) {
        recordPtyEngineEnd(sessionId, Date.now(), true, last.startedAt);
      }
    }
    return timeline;
  } catch (error) {
    timeline.dispose();
    throw error;
  }
};

let foldClient: FoldClient | null = null;
const client = () => foldClient ??= createFoldClient((message, detail) => log.warn(message, detail), (message, detail) => log.info(message, detail));

/**
 * The session's archive removed by the fold process alone, between the session's folds (`fold-worker.ts`): a fold
 * running or asked before writes nothing into it after, and one asked after keeps what it writes. ❌ Removed here too:
 * this process is not in the session's queue, and would remove what the next fold of the session wrote meanwhile.
 * Then the flat one an older build wrote, which no fold writes.
 */
export async function dropFoldedArchive(sessionId: string): Promise<void> {
  const checkpoint = timelineArchiveFile(sessionId);
  if (checkpoint) {
    await client().drop(checkpoint).catch((error: unknown) => {
      log.warn('A session\'s timeline checkpoint folder could not be removed: it stays on disk', { sessionId, error: String(error) });
    });
  }
  await retireFlatArchiveAgain(sessionId);
}

/** What the fold process folds a session from; null when there is no place for its checkpoint. */
function foldRequest(input: { locator: SessionRecordLocator | null; place?: RecordPlace; journal: SessionRecordLocator | null; sessionId: string;
  parentLineage?: readonly RecordLineageNode[]; answerableQuestions?: boolean; journalPrimary?: boolean }): FoldRequest | null {
  const checkpoint = timelineArchiveFile(input.sessionId);
  const turns = timelineTurnsDir(input.sessionId);
  if (!checkpoint || !turns) return null;
  void retireFlatArchive(input.sessionId);
  return {
    locator: input.locator,
    ...(input.place ? { place: input.place } : {}),
    journal: input.journal,
    sessionId: input.sessionId,
    checkpoint,
    turns,
    ...(input.parentLineage ? { parentLineage: input.parentLineage } : {}),
    ...(input.answerableQuestions ? { answerableQuestions: true } : {}),
    ...(input.journalPrimary ? { journalPrimary: true } : {}),
  };
}

/**
 * The session's live fold in the fold process. Its failure, the record's own (not written yet, unreadable) or the
 * process's (it ran out of memory, or exited: `FoldProcessError`), is thrown as the fold met it; the next open starts a
 * new process. ❌ Asked again here: the subscription that reads it does, a bounded number of times (@@@fold-process-ended). ❌ The record
 * read here instead: that would put the heaviest read on the process that must not fall, at the moment memory is shortest.
 */
async function openFeed(request: FoldRequest, hostEnds: ReturnType<typeof ptyTurnEnds> | undefined, onError?: (error: unknown) => void) {
  // The fold failing once open is the timeline's failure, and its entry is evicted (`subscriptions.ts`). Its sources: the
  // subscriptions end with `record_watch_failed`, and the page shows the error. The process: they open the session again.
  return client().open(request, { ...(hostEnds ? { hostEnds } : {}), failed: (error: Error) => onError?.(error) });
}

/**
 * What the index reads a session from: the checkpoint and turn store the fold process wrote, folded to now first. The
 * index never reads the record itself (@@@one-fold); a fold that failed is handed on, for the index to meet as a read.
 */
export function foldedIndexSources(row: SessionRow, location: SessionRecordLocation): IndexSources {
  const plain = () => indexSource(row, location);
  return {
    plain,
    async folded() {
      const source = plain();
      const request = foldRequest({ locator: source.locator, ...(source.place ? { place: source.place } : {}), journal: source.journal, sessionId: row.id,
        ...(remoteAnswerFor(row) ? { answerableQuestions: true } : {}), journalPrimary: row.runtime === 'acp' });
      if (!request || (!source.locator && !source.journal)) return source;
      const folded = { checkpoint: request.checkpoint, turns: request.turns };
      try {
        // In the format the fold reads, as the timeline opens it (`@@@journal-v3-migration`).
        if (source.journal) await ensureJournal(row.id);
        await client().fold({ ...request, ...(source.hostEnds ? { hostEnds: source.hostEnds } : {}) }, 'index');
        return { ...source, folded };
      } catch (error) {
        // A record that is nowhere is said as missing; the index tries it again a day later (`session-index/worker.ts`).
        if ((error as Error).name === 'SessionRecordNotFoundError') log.warn('sessionTimeline: record missing', { sessionId: row.id, error: (error as Error).message });
        return { ...source, folded: { ...folded, failure: { name: (error as Error).name, message: (error as Error).message } } };
      }
    },
  };
}

/**
 * The session's v1 journal converted and checked in the fold process (`journal-convert.ts`), folded as its index folds
 * it; null when there is no place for a fold's files or no journal.
 */
export async function convertJournalInFold(row: SessionRow, location: SessionRecordLocation, conversion: Conversion): Promise<ConversionVerdict | null> {
  const source = indexSource(row, location);
  const request = foldRequest({ locator: source.locator, ...(source.place ? { place: source.place } : {}), journal: source.journal, sessionId: row.id,
    ...(remoteAnswerFor(row) ? { answerableQuestions: true } : {}), journalPrimary: row.runtime === 'acp' });
  if (!request || !source.journal) return null;
  return client().convert({ ...request, ...(source.hostEnds ? { hostEnds: source.hostEnds } : {}) }, conversion);
}

export let timelineFactory: SessionTimelineFactory | null = defaultTimelineFactory;

export function setSessionTimelineFactory(next: SessionTimelineFactory | null): void {
  timelineFactory = next;
}
