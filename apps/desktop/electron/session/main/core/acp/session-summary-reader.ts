import { sessionStateSchema, sessionSummarySchema, type SessionState, type SessionSummary } from '@gugu/session-core/acp';
import { ReplicaState } from '@gugu/session-wire';
import { z } from 'zod';
import { workEndKind } from './agent-status-transition';
import { initializeAcpRuntimeProcess } from './controller';

const sessionSummaryListSchema = z.record(z.string(), sessionSummarySchema);

export async function readAcpSessionSummaries(): Promise<Record<string, SessionSummary>> {
  const handle = await initializeAcpRuntimeProcess();
  const replica = new ReplicaState<Record<string, SessionSummary>>(
    handle.client.sessions.state(undefined, 'list'),
    { schema: sessionSummaryListSchema }
  );
  try {
    await replica.ready;
    return replica.current();
  } finally {
    void replica.dispose();
  }
}

/**
 * 一条活会话此刻在运行时里的状态(`session.state`)。会话不在运行时里 = null(读它的 cell 会 NOT_FOUND,
 * 先看 `sessions.list` 再订,同 live-permissions)。
 */
export async function readAcpSessionState(sessionId: string): Promise<SessionState | null> {
  const summary = Object.values(await readAcpSessionSummaries()).find((row) => row.sessionId === sessionId);
  if (!summary || summary.lifecycle === 'closed' || summary.lifecycle === 'lost') return null;
  const handle = await initializeAcpRuntimeProcess();
  const replica = new ReplicaState<SessionState>(handle.client.session.state({ sessionId }, 'state'), { schema: sessionStateSchema });
  try {
    await replica.ready;
    return replica.current();
  } finally {
    void replica.dispose();
  }
}

/**
 * @@@end-reply-before-restart - a reply still running when its session restarts is stopped the way Stop stops it,
 * and the restart waits until that turn has ended. Cancelled, the agent writes the turn as far as it went to its own
 * record and answers the prompt. Killed mid-reply, it never writes the reply: its record holds the prompt alone, and
 * what the person was reading leaves the timeline once the runtime lets go of the turn.
 *
 * An engine that has not done so END_REPLY_MS after this was asked is stopped as it is, its reply cut short: the restart is also the way out of a stuck one.
 *
 * Answers whether a reply was cut short: false when none ran, or it finished by itself before the stop reached it.
 */
const END_REPLY_MS = 10_000;
export async function endRunningReply(sessionId: string, cancelTurn: () => Promise<{ success: boolean }>): Promise<boolean> {
  const late = new AbortController();
  const timer = setTimeout(() => late.abort(), END_REPLY_MS);
  const stuck = new Promise<true>((resolve) => late.signal.addEventListener('abort', () => resolve(true)));
  try {
    return await Promise.race([replyCutShort(sessionId, cancelTurn, late.signal), stuck]);
  } finally {
    clearTimeout(timer);
  }
}

async function replyCutShort(sessionId: string, cancelTurn: () => Promise<{ success: boolean }>, late: AbortSignal): Promise<boolean> {
  const replying = (lifecycle: SessionState['lifecycle'] | undefined) => lifecycle === 'working' || lifecycle === 'cancelling';
  const summary = Object.values(await readAcpSessionSummaries()).find((row) => row.sessionId === sessionId);
  if (!replying(summary?.lifecycle)) return false;
  const handle = await initializeAcpRuntimeProcess();
  const replica = new ReplicaState<SessionState>(handle.client.session.state({ sessionId }, 'state'), { schema: sessionStateSchema });
  try {
    await replica.ready;
    // The restart went on without it: what replies now is not the reply this was asked to end.
    if (late.aborted) return true;
    const ended = new Promise<SessionState>((resolve) => {
      if (!replying(replica.current().lifecycle)) return resolve(replica.current());
      const stop = replica.onChange((state) => {
        if (replying(state.lifecycle)) return;
        stop();
        // Kept as it stopped: a queued message starts at once and clears how this reply ended.
        resolve(state);
      });
    });
    if (replica.current().lifecycle === 'working' && !(await cancelTurn()).success) {
      throw new Error(`session ${sessionId} could not stop its running reply before restarting`);
    }
    return workEndKind(sessionId, await ended) !== 'stop';
  } finally {
    void replica.dispose();
  }
}
