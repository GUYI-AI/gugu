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
import { createFoldClient, FoldThreadError, type FoldClient } from './fold-client';
import type { FoldLane } from './fold-schedule';
import type { SessionRow } from '@main/db/schema';
import type { IndexSources } from '../session-index/session-index';
import type { SessionRecordLocation } from './locate';
import { indexSource, readSessionRow, remoteAnswerFor, toolSpellingFor } from './session-rows';
import type { GuguToolSpelling } from '@gugu/session-core/acp';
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
  parentLineage?: readonly RecordLineageNode[];
}) => Promise<SessionTimeline>;

/**
 * 默认实现走**动态 import**：那个 barrel 往下拖 node:fs 与 better-sqlite3，静态引进来
 * 会让每一个只想测服务层记账的用例都替记录源交税（也会把原生模块拖进不需要它的进程）。
 * 真开一份时间线的那一刻才加载。
 */
const defaultTimelineFactory: SessionTimelineFactory = async ({ locator, journal, conversationId: sessionId, answerableQuestions, parentLineage, onError }) => {
  const { createSessionRecordSource, createSessionTimeline, emptyRecordSource, readRecordImage } = await import(
    '@gugu/session-core/session-record'
  );
  const own = locator ?? journal;
  if (!own) throw new Error(`session ${sessionId}: neither a record nor a journal to read`);
  const source = locator ? createSessionRecordSource(locator, { parentLineage }) : emptyRecordSource(own);
  // A record that can be resumed is read whole on the fold thread only, and here from where the fold left off. One that
  // cannot (a SQLite store, the journal) has nothing to go on from: it is read here, once, as it always was.
  const row = readSessionRow(sessionId, { includeArchived: true });
  // Without its row the session's harness is unknown: only the canonical `mcp__` names read.
  const toolSpelling: GuguToolSpelling = row ? toolSpellingFor(row) : { kind: 'unmeasured' };
  const archive = locator && source.resumePoint ? await foldedArchive({ locator, sessionId, parentLineage, answerableQuestions, toolSpelling }, 'open') : null;
  if (locator && source.resumePoint && !archive && timelineArchiveFile(sessionId)) {
    log.warn('sessionTimeline: the fold gave no archive; the record is read here whole', { sessionId, harness: locator.harness });
  }
  const pty = row && row.runtime !== 'acp';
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
    toolSpelling,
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
export function foldedIndexSources(row: SessionRow, location: SessionRecordLocation): IndexSources {
  const plain = () => indexSource(row, location);
  return {
    plain,
    async folded() {
      const source = plain();
      const turns = timelineTurnsDir(row.id);
      if (!source.locator || !turns) return source;
      // The record's own failure (not written yet, unreadable) is the index worker's to meet and report on its read, as
      // without a fold; the thread failing twice fails this read, and the index asks again later.
      const archive = await foldedArchive({ locator: source.locator, sessionId: row.id, toolSpelling: source.toolSpelling, ...(remoteAnswerFor(row) ? { answerableQuestions: true } : {}) }, 'index')
        .catch((error: unknown) => { if (error instanceof FoldThreadError) throw error; return null; });
      return archive ? { ...source, folded: { archive, turns } } : source;
    },
  };
}

/**
 * The record folded on the fold thread (`fold.ts`). The record's own failure (not written yet, unreadable) is thrown as
 * the fold met it, the same a read here would meet. The thread failing (it ran out of memory, or exited) is not the
 * record's: the fold is asked once more, of a new thread; failing again, the open fails, and the next open asks again.
 * ❌ The record is never read whole here instead: that would put the heaviest read on the thread that must not fall,
 * at the moment memory is shortest.
 */
async function foldedArchive(input: { locator: SessionRecordLocator; sessionId: string; parentLineage?: readonly RecordLineageNode[]; answerableQuestions?: boolean; toolSpelling: GuguToolSpelling }, lane: FoldLane) {
  const checkpoint = timelineArchiveFile(input.sessionId);
  const turns = timelineTurnsDir(input.sessionId);
  // No place for archives (no user data directory): nothing to fold into, the record is read where it is opened.
  if (!checkpoint || !turns) return null;
  const client = foldClient ??= createFoldClient((message, detail) => log.warn(message, detail), (message, detail) => log.info(message, detail));
  const request = {
    locator: input.locator,
    sessionId: input.sessionId,
    checkpoint,
    turns,
    ...(input.parentLineage ? { parentLineage: input.parentLineage } : {}),
    ...(input.answerableQuestions ? { answerableQuestions: true } : {}),
    toolSpelling: input.toolSpelling,
  };
  try {
    return await client.fold(request, lane);
  } catch (error) {
    if (!(error instanceof FoldThreadError)) throw error;
    log.warn('sessionTimeline: fold thread failed; folding again on a new thread', { sessionId: input.sessionId, error: String(error) });
    return await client.fold(request, lane);
  }
}

export let timelineFactory: SessionTimelineFactory | null = defaultTimelineFactory;

export function setSessionTimelineFactory(next: SessionTimelineFactory | null): void {
  timelineFactory = next;
}
