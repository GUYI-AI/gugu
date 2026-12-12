import { ACP_REPLY_GRACE_MS, sessionStateSchema, sessionSummarySchema, type SessionState, type SessionSummary } from '@gugu/session-core/acp';
import { ReplicaState } from '@gugu/session-wire';
import { z } from 'zod';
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
 * and the restart gives that turn a bounded chance to end before tearing down its adapter. Cancelled, the agent writes the turn as far as it went to its own
 * record and answers the prompt. Killed mid-reply, it never writes the reply: its record holds the prompt alone, and
 * what the person was reading leaves the timeline once the runtime lets go of the turn.
 */
export async function endRunningReply(sessionId: string, cancelTurn: () => Promise<{ success: boolean }>): Promise<void> {
  const replying = (lifecycle: SessionState['lifecycle'] | undefined) => lifecycle === 'working' || lifecycle === 'cancelling';
  const summary = Object.values(await readAcpSessionSummaries()).find((row) => row.sessionId === sessionId);
  if (!replying(summary?.lifecycle)) return;
  const handle = await initializeAcpRuntimeProcess();
  const replica = new ReplicaState<SessionState>(handle.client.session.state({ sessionId }, 'state'), { schema: sessionStateSchema });
  try {
    await replica.ready;
    const state = replica.current();
    if (!replying(state.lifecycle)) return;
    const ended = Promise.withResolvers<void>();
    const stop = replica.onChange(next => { if (!replying(next.lifecycle)) ended.resolve(); });
    const remaining = state.cancelDeadlineAt === undefined ? ACP_REPLY_GRACE_MS : Math.max(0, state.cancelDeadlineAt - Date.now());
    const timer = setTimeout(ended.resolve, remaining);
    try {
      if (state.lifecycle === 'working') {
        const cancel = cancelTurn().then(result => {
          if (!result.success) throw new Error(`session ${sessionId} could not stop its running reply before restarting`);
          return ended.promise;
        });
        await Promise.race([cancel, ended.promise]);
      } else await ended.promise;
    } finally {
      clearTimeout(timer);
      stop();
    }
  } finally {
    void replica.dispose();
  }
}
