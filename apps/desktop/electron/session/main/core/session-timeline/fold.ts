import type { DisplayLeaseSession } from './display-lease';
import { stat } from 'node:fs/promises';
import { createSessionRecordSource, type RecordLineageNode, type SessionRecordLocator } from '@gugu/session-core/session-record';
import type { DisplayHead } from '@gugu/session-core/session-record/display-contract';
import { openDisplayPromptReceipts } from './display-prompt-receipts';
import { repairSessionDisplay, type DisplayRepairPosition } from './display-repair';
import { openDisplayTimeline } from './display-timeline';
import type { SessionTimelineDeps } from '@gugu/session-core/session-record';

export type FoldRequest = {
  locator: SessionRecordLocator;
  parentLineage?: readonly RecordLineageNode[];
  sessionId: string;
  userData: string;
  /** Read-only point lookups for the host's original prompts and turn identities. */
  hostDatabase?: string;
  journal?: SessionRecordLocator;
  hostEnds?: readonly { cutoff: number; endedAt?: number }[];
  answerableQuestions?: boolean;
  /** Internal: historical preparation owns no polling driver. */
  worker?: boolean;
  /** Who waits for this fold; orders the queue when the shared heap cannot run every fold at once (fold-admission.ts). */
  priority?: FoldPriority;
};

/** viewing: an open conversation repairs what is on screen; opened: a person just opened it; background: index and restore. */
export type FoldPriority = 'viewing' | 'opened' | 'background';

export type FoldReply =
  | { id: number; started: { fileBytes: number | null; at: number } }
  | { id: number; head: DisplayHead }
  | { id: number; error: { name: string; message: string } }
  | { id: number; warning: string };
export type FoldJob = { id: number; request: FoldRequest; repair?: DisplayRepairPosition };
export type FoldWorkerMessage = FoldJob | { maintenance: DisplayLeaseSession };
export type FoldWorkerReply = FoldReply | { maintenance: DisplayLeaseSession; error?: string };

/** The worker publishes segments during the read. No historical body crosses its port. */
export async function prepareSessionDisplay(request: FoldRequest, started?: (fileBytes: number | null) => void): Promise<DisplayHead> {
  if (started) {
    const source = createSessionRecordSource(request.locator, { parentLineage: request.parentLineage });
    try {
      const path = await source.recordPath?.().catch(() => null);
      started(path ? await stat(path).then(info => info.size, () => null) : null);
    } finally { source.stop(); }
  }
  return withDisplayReceipts(request, async deps => {
    const opened = await openDisplayTimeline({ ...request, worker: true }, deps);
    try { return await opened.flush(); }
    finally { await opened.close(); }
  });
}

export async function prepareDisplayRepair(request: FoldRequest, repair: DisplayRepairPosition): Promise<DisplayHead> {
  const head = await withDisplayReceipts(request, deps => repairSessionDisplay(request, deps, repair));
  if (!head) throw new Error('The display segment no longer belongs to the current directory');
  return head;
}

type DisplayReceipts = Pick<SessionTimelineDeps, 'hostPrompts' | 'promptTurns' | 'hostTurnEnds'>;

async function withDisplayReceipts<T>(request: FoldRequest, read: (deps: DisplayReceipts) => Promise<T>): Promise<T> {
  const receipts = request.hostDatabase && openDisplayPromptReceipts(request.hostDatabase, request.sessionId);
  const ends = request.hostEnds;
  try {
    return await read({
      ...(receipts ? { hostPrompts: receipts.hostPrompts, promptTurns: receipts.promptTurns } : {}),
      ...(ends ? { hostTurnEnds: { read: () => ends, subscribe: () => () => {} } } : {}),
    });
  } finally { if (receipts) receipts.close(); }
}
