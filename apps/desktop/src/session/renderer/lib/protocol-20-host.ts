import { MIN_SERVER_PROTOCOL } from '@gugu/core/cloud/serverMachineHealth';
import type { RpcRouter } from '@main/rpc';
import type { createRPCClient } from '@shared/lib/ipc/rpc';
import { SESSIONPAGE_SESSION_RELOAD_CHANNEL, type SessionReloadRequest, type SessionReloadResponse } from '@/session/shared/core/agents/session-reload';

/** This file serves hosts that speak protocol 20. Raising the floor fails here: delete it with its two callers. */
MIN_SERVER_PROTOCOL satisfies 20;

declare module '@/session/shared/core/agents/session-reload' {
  interface ReplyContinuation {
    /** The reply the asker saw running. Read only below; a newer host knows by itself whether it cut a reply short. */
    turnReferenceId?: string;
  }
}

const protocols = new Map<string, unknown>();

/** What each machine said when its window opened. */
export function noteHostProtocol(deviceId: string, protocol: unknown): void {
  protocols.set(deviceId, protocol);
}

/** A protocol 20 host applies a change and leaves the start, or the words that continue the reply, to the asker. */
export async function finishOnProtocol20Host(
  deviceId: string, host: ReturnType<typeof createRPCClient<RpcRouter>>, channel: string, args: unknown[], answer: unknown,
): Promise<void> {
  if (protocols.get(deviceId) !== 20) return;
  if (channel === 'sessions.restartSession') return host.sessions.lifeStart(args[1] as string, 'retry');
  if (channel !== SESSIONPAGE_SESSION_RELOAD_CHANNEL) return;
  const { sessionId, continueWith } = args[0] as SessionReloadRequest;
  const { ok, notStarted } = answer as SessionReloadResponse;
  if (!ok) return;
  if (notStarted) return host.sessions.lifeStart(sessionId, 'retry');
  if (!continueWith) return;
  // The old engine is stopped by now, so the turn cannot change any more. A cursor of no epoch makes the host read its
  // record to the end and answer with a whole snapshot; `sessionSnapshot` may answer from before the last lines.
  const read = await host.sessionTimeline.sessionAfter({ conversationId: sessionId, cursor: { epoch: '', seq: 0 }, trim: true });
  if (!read.ok) throw new Error(read.error.message);
  const turns = read.value.ok ? [] : read.value.snapshot.turns;
  if (turns.some(({ referenceId, outcome }) => !!referenceId && referenceId === continueWith.turnReferenceId && outcome?.kind === 'done')) return;
  const { enqueueSessionInput } = await import('@/lib/outbox/kinds/sessionInput');
  await enqueueSessionInput({ deviceId, sessionId, text: continueWith.text, id: continueWith.messageId, queued: false });
}
