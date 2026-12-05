import { ptyTurnEnds, recordPtyEngineEnd } from '../sessions/pty-turn-ends';
import { sessionEngine, sessionProcess } from '../sessions/session-process';
import { nativePromptReceipt, promptTurnByNativeId, promptTurnsByReceipt } from '../sessions/native-prompt-receipts';
import {
  type RecordLineageNode,
  type SessionRecordLocator,
  type SessionTimeline,
} from '@gugu/session-core/session-record';
import { log } from '@main/lib/logger';
import { timelineArchiveFile, timelineTurnsDir } from './archive-store';
import { createTurnStore } from './turn-store';
import { createFoldClient, type FoldClient } from './fold-client';
import type { SessionRow } from '@main/db/schema';
import type { IndexSource } from '../session-index/worker';
import type { SessionRecordLocation } from './locate';
import { indexSource, readSessionRow, remoteAnswerFor } from './session-rows';
import { countTurnHandover } from './turn-handovers';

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
  /** Gugu's journal of the session (`session-journal.ts`), read beside the record. */
  journal?: SessionRecordLocator | null;
  conversationId: string;
  /** 记录里认出来的提问宿主能不能代答(#6798);能 ⇒ 提问结算带上整份题目。 */
  answerableQuestions?: boolean;
  readMode?: 'snapshot';
  parentLineage?: readonly RecordLineageNode[];
}) => Promise<SessionTimeline>;

/**
 * 默认实现走**动态 import**：那个 barrel 往下拖 node:fs 与 better-sqlite3，静态引进来
 * 会让每一个只想测服务层记账的用例都替记录源交税（也会把原生模块拖进不需要它的进程）。
 * 真开一份时间线的那一刻才加载。
 */
const defaultTimelineFactory: SessionTimelineFactory = async ({ locator, journal, conversationId: sessionId, answerableQuestions, readMode, parentLineage, onError }) => {
  const { createSessionRecordSource, createSessionTimeline, emptyRecordSource, readRecordImage, openTrace } = await import(
    '@gugu/session-core/session-record'
  );
  const own = locator ?? journal;
  if (!own) throw new Error(`session ${sessionId}: neither a record nor a journal to read`);
  // 存档只是捷径:读不出来 / 对不上,`createSessionTimeline` 自己会退回整份重读。
  const openAt = openTrace.now();
  openTrace.drain();
  const archive = !locator || readMode === 'snapshot' ? null : await foldedArchive({ locator, sessionId, parentLineage, answerableQuestions });
  openTrace.step('main: foldedArchive (worker round trip, incl. structured clone of the archive)', openAt, { archived: !!archive, archivedAt: Date.now() });
  const mainAt = openTrace.now();
  const row = readSessionRow(sessionId, { includeArchived: true });
  const pty = row && row.runtime !== 'acp';
  const source = locator ? createSessionRecordSource(locator, { readMode, parentLineage }) : emptyRecordSource(own);
  const turns = locator ? timelineTurnsDir(sessionId) : null;
  const timeline = await createSessionTimeline(source, {
    onError,
    readRecordImage,
    sessionId,
    ...(turns ? { turnStore: createTurnStore(turns) } : {}),
    ...(pty && locator ? { hostTurnEnds: ptyTurnEnds(sessionId, locator.providerSessionId) } : {}),
    archive,
    ...(journal ? { journal: createSessionRecordSource(journal) } : {}),
    ...(answerableQuestions ? { answerableQuestions } : {}),
    hostPrompts: (digest) => nativePromptReceipt(sessionId, digest),
    promptTurns: { byReceipt: (digest) => promptTurnsByReceipt(sessionId, digest), byNativeId: (nativeId) => promptTurnByNativeId(sessionId, nativeId) },
    // @@@turn-identity - every handover is counted (resource monitor `turnHandovers`); a miss is the one case a running
    // turn's rows are drawn again, so it is also logged.
    onTurnHandedOver: (outcome) => {
      const harness = locator?.harness ?? 'journal';
      countTurnHandover(harness, outcome);
      if (outcome !== 'kept') log.warn('turn identity: record turn kept its own id', { sessionId, harness, reason: outcome });
    },
  });
  openTrace.step('main: createSessionTimeline from the archive', mainAt);
  openTrace.step('main: factory total', openAt);
  log.info('openTrace', { where: 'main', sessionId, ...openTrace.drain() });
  try {
    // Observe only an uncovered native turn. Reopening an ended record must not create new end facts.
    const last = timeline.getSnapshot().turns.at(-1);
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

/** What the index reads a session from: its record as the fold thread folds it for the chat, so it is not read twice. */
export async function foldedIndexSource(row: SessionRow, location: SessionRecordLocation): Promise<IndexSource> {
  const source = indexSource(row, location);
  const turns = timelineTurnsDir(row.id);
  if (!source.locator || !turns) return source;
  const archive = await foldedArchive({ locator: source.locator, sessionId: row.id, ...(remoteAnswerFor(row) ? { answerableQuestions: true } : {}) });
  return archive ? { ...source, folded: { archive, turns } } : source;
}

/** The record folded on the fold thread (`fold.ts`); if that thread fails, the timeline folds the record here. */
async function foldedArchive(input: { locator: SessionRecordLocator; sessionId: string; parentLineage?: readonly RecordLineageNode[]; answerableQuestions?: boolean }) {
  const checkpoint = timelineArchiveFile(input.sessionId);
  const turns = timelineTurnsDir(input.sessionId);
  if (!checkpoint || !turns) return null;
  log.info('openTrace', { where: 'fold-request', sessionId: input.sessionId, threadStarted: !!foldClient, caller: new Error().stack?.split('\n').slice(2, 7).join(' | ') });
  try {
    return await (foldClient ??= createFoldClient((message, detail) => log.warn(message, detail),
      (message, detail) => log.info(message, detail))).fold({
      locator: input.locator,
      sessionId: input.sessionId,
      checkpoint,
      turns,
      ...(input.parentLineage ? { parentLineage: input.parentLineage } : {}),
      ...(input.answerableQuestions ? { answerableQuestions: true } : {}),
    });
  } catch (error) {
    log.warn('sessionTimeline: fold thread failed; the record is read without its archive', { sessionId: input.sessionId, error: String(error) });
    return null;
  }
}

export let timelineFactory: SessionTimelineFactory | null = defaultTimelineFactory;

export function setSessionTimelineFactory(next: SessionTimelineFactory | null): void {
  timelineFactory = next;
}
