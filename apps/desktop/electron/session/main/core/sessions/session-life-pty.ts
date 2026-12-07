import { declaredInjectionTiming } from '@gugu/session-core/agents/plugins';
import { resolveSessionpageSessionIntegration } from '@gugu/session-plugins/agents';
import type {
  AdmittedChannel, BoundIdentity, CapabilityGrant, ExitFact, Gen, Have, PlatformTicket, ProcessLease,
  ResolvedCli, StageName, StageOut, WorkspaceLease,
} from '@gugu/core/local/session-life/types';
import { isAgentActive } from '@gugu/core/shared/agentStatus';
import { resolveSession } from '@main/core/projects/utils';
import { agentStatusWriter } from '@main/core/agent-status/agent-status-writer';
import { sessionLife } from './session-life';
import { getSessions } from './getSessions';
import { spawnPtySession } from './hydrateSession';
import { claimPtyEngine, onPtyEngineExit, releasePtyEngine } from './pty-engine-life';
import { isDeliveryRejectedBeforeAdmission } from './delivery-rejection';
import { isNoLocalMessageEncodingError } from './impl/keystroke-injection';
import { clearDeliveryLive, untilDeliveryLive } from './session-delivery-live';
import { getSessionMessageRouter } from './session-message-router';
import { sessionService } from './session-service';
import type { LegAdapter, PendingRow } from './session-life-adapter';

/**
 * The terminal leg: a PTY engine (Claude TUI, Codex TUI, the other terminal harnesses). The provider prepares and
 * spawns everything itself, so the stages before `process` carry nothing; `process` is the spawn (or a tmux reattach),
 * `channel` the provider's delivery coming up. The provider decides no restarts: its engine ending is this leg's exit.
 */
type Row = Awaited<ReturnType<typeof getSessions>>[number];
type Spawned = { projectId: string };
const NONE = { kind: 'none' } as const;
const lease = <T>(value: T) => value as unknown;
const read = <T>(value: object): T => value as T;

async function sessionRow(sessionId: string): Promise<Row> {
  const row = (await getSessions()).find(candidate => candidate.id === sessionId);
  if (!row) throw new Error(`Session ${sessionId} was not found`);
  if (row.runtime !== 'pty') throw new Error(`Session ${sessionId} is not a terminal session`);
  return row;
}

function transportOf(row: Row) {
  return resolveSessionpageSessionIntegration(row.providerId, 'tui');
}

export function createPtyLegAdapter(sessionId: string): LegAdapter {
  let row: Row | null = null;
  // An idle-only harness takes the next row at an idle prompt: Life hears its turn edges from the status writer.
  let unwatchTurns: (() => void) | null = null;
  const stopWatchingTurns = () => { unwatchTurns?.(); unwatchTurns = null; };
  const known = () => { if (!row) throw new Error('terminal leg stage ran before identity'); return row; };
  const stages: { [K in StageName]: (have: Have<K>, signal: AbortSignal, gen: Gen) => Promise<StageOut[K]> } = {
    async identity(): Promise<BoundIdentity> {
      row = await sessionRow(sessionId);
      return { kind: 'private' };
    },
    async workspace(): Promise<WorkspaceLease> {
      await sessionService.ensureSessionMounted(sessionId);
      return NONE;
    },
    capabilities: async (): Promise<CapabilityGrant> => NONE,
    platform: async (): Promise<PlatformTicket> => NONE,
    cli: async (): Promise<ResolvedCli> => NONE,
    async process(): Promise<ProcessLease> {
      clearDeliveryLive(sessionId);
      claimPtyEngine(sessionId);
      if (!(await spawnPtySession(known().projectId, sessionId))) {
        throw Object.assign(new Error('The agent no longer has this conversation; start it again or start a new task'),
          { name: 'ProviderSessionMissing', awaitsPerson: true, recheckOnInput: true });
      }
      return lease<Spawned>({ projectId: known().projectId }) as ProcessLease;
    },
    async channel(_have, signal, gen): Promise<AdmittedChannel> {
      // A harness without a message transport never comes up for delivery and is never handed a row (sendMessage refuses).
      if (transportOf(known()).messageTransport !== 'none') await untilDeliveryLive(sessionId, signal);
      const timing = declaredInjectionTiming(transportOf(known()));
      if (timing === 'idle-only') {
        stopWatchingTurns();
        unwatchTurns = agentStatusWriter.on('agent:status', change => {
          if (change.sessionId === sessionId) sessionLife().turn(sessionId, isAgentActive(change.reading));
        });
      }
      return lease({ gen, timing, nativeSession: null }) as AdmittedChannel;
    },
  };
  return {
    leg: 'pty',
    // The provider's declared timing; the channel stage repeats it for the run it admits.
    timing: 'next-tool-call',
    run: (at, have, ctx) => {
      ctx.signal.throwIfAborted();
      return (stages[at] as (have: unknown, signal: AbortSignal, gen: Gen) => Promise<StageOut[typeof at]>)(have, ctx.signal, ctx.gen);
    },
    dispatch: async (have, pending) => dispatchPty(sessionId, read<Spawned>(have.process), known(), pending),
    async teardown(have) {
      stopWatchingTurns();
      clearDeliveryLive(sessionId);
      try {
        if (!have.process) return;
        const mount = resolveSession(read<Spawned>(have.process).projectId, sessionId);
        if (mount?.sessions.ownsSession(sessionId)) await mount.sessions.stopSession(sessionId);
      } finally {
        releasePtyEngine(sessionId);
      }
    },
    onExit: (_have, cb) => onPtyEngineExit(sessionId, (exit): void => {
      stopWatchingTurns();
      clearDeliveryLive(sessionId);
      const fact: ExitFact = { processExited: true, cause: { name: exit.cause.name, message: exit.cause.message }, code: exit.code, signal: exit.signal };
      cb(fact);
    }),
  };
}

async function dispatchPty(sessionId: string, spawned: Spawned, row: Row, pending: PendingRow): ReturnType<LegAdapter['dispatch']> {
  const message = {
    id: pending.message.id,
    text: pending.message.text,
    kind: pending.kind === 'session-direct' ? 'session-direct' as const : 'ordinary' as const,
    ...(pending.message.delivery ? { delivery: pending.message.delivery } : {}),
  };
  let receipt: { status: 'not-ready'; reason?: string } | { status: 'accepted'; messageId: string; nativeReceiptId?: string };
  try {
    if (transportOf(row).messageTransport === 'router') {
      const router = getSessionMessageRouter();
      if (!router) throw new Error('no session message router is installed');
      receipt = await router(sessionId, message);
    } else {
      const mount = resolveSession(spawned.projectId, sessionId);
      if (!mount?.sessions.sendMessage) throw new Error(`session ${sessionId} has no local-session message adapter`);
      receipt = await mount.sessions.sendMessage(row, message);
    }
  } catch (error) {
    // Only a refusal before the provider took a byte fails the row; anything else is an unknown outcome (Life's fault).
    if (!isNoLocalMessageEncodingError(error) && !isDeliveryRejectedBeforeAdmission(error)) throw error;
    return { result: 'rejected-before-admission', cause: { name: (error as Error).name, message: (error as Error).message } };
  }
  if (receipt.status === 'not-ready') {
    return { result: 'channel-lost', cause: { name: 'TerminalChannelLost', message: receipt.reason ?? 'The terminal session took no input' } };
  }
  return { result: 'accepted', nativeReceiptId: receipt.nativeReceiptId ?? null };
}
