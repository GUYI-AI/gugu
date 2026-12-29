import { connectionDriftAdmission } from '@main/core/agents/connection-launches';
import { declaredInjectionTiming } from '@gugu/session-core/agents/plugins';
import { resolveSessionpageSessionIntegration } from '@gugu/session-plugins/agents';
import type {
  AdmittedChannel, BoundIdentity, CapabilityGrant, ExitFact, Gen, Have, PlatformTicket, ProcessLease,
  ResolvedCli, StageName, StageOut, WorkspaceLease,
} from '@gugu/core/local/session-life/types';
import { isAgentActive } from '@gugu/core/shared/agentStatus';
import { persistedWorkspacePath, resolveSession } from '@main/core/projects/utils';
import { provisionStartIdentity } from '@main/core/acp/runtime-process/host';
import { RETIRED_REMOTE_WORKSPACE_MESSAGE } from '@main/core/workspaces/resolve-workspace-kind';
import { agentStatusWriter } from '@main/core/agent-status/agent-status-writer';
import { getPlugin } from '@main/core/agents/plugin-registry';
import { hasStatusSource } from '@shared/core/sessions/initial-agent-status';
import { getSessions } from './getSessions';
import { sessionAgentDisplayName } from './agent-display-name';
import { markLostRecord, releaseUnreportedClaim, releaseUnusedClaim, spawnPtySession } from './hydrateSession';
import { claimPtyEngine, onPtyEngineExit, releasePtyEngine } from './pty-engine-life';
import { isDeliveryRejectedBeforeAdmission } from './delivery-rejection';
import { isNoLocalMessageEncodingError } from './impl/keystroke-injection';
import { clearDeliveryLive, untilDeliveryLive } from './session-delivery-live';
import { getSessionMessageRouter } from './session-message-router';
import { withDeferredMessagesBeforeAdmission } from './session-deferred-messages';
import { sessionService } from './session-service';
import type { LegAdapter, PendingRow } from './session-life-adapter';
import { endSessionSandbox, recordSessionSandbox } from '../../../../foundation/session-sandbox';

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
  // The terminal's working/idle, from the status writer: a waiting row is written only to an idle terminal.
  let agentBusy = false;
  /** A first start whose channel has not come up yet. */
  let opening = false;
  /** A first start, and whether its engine ended by itself: a person's stop leaves the claim. */
  let first = false;
  let ended = false;
  const known = () => { if (!row) throw new Error('terminal leg stage ran before identity'); return row; };
  const stages: { [K in StageName]: (have: Have<K>, signal: AbortSignal, gen: Gen) => Promise<StageOut[K]> } = {
    async identity(): Promise<BoundIdentity> {
      const current = row = await sessionRow(sessionId);
      const cwd = current.workspaceId ? persistedWorkspacePath(current.workspaceId) : null;
      if (!cwd) throw new Error(RETIRED_REMOTE_WORKSPACE_MESSAGE);
      opening = first = !current.providerSessionId;
      ended = false;
      const identity = await provisionStartIdentity(
        { sessionId, providerId: current.providerId, projectId: current.projectId, cwd, surface: 'tui' },
        current.providerSessionId ? 'resume' : 'fresh', { agentDisplayName: await sessionAgentDisplayName(sessionId) });
      return identity ? { kind: 'bound', agentUserId: identity.guguAgentUserId } : { kind: 'private' };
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
      // A terminal never runs in the sandbox; one that should is refused at spawn (local-session.ts).
      recordSessionSandbox(sessionId, 'open', stages);
      if (!(await spawnPtySession(known().projectId, sessionId))) {
        throw Object.assign(new Error('The agent no longer has this conversation; start it again or start a new task'),
          { name: 'ProviderSessionMissing', awaitsPerson: true, recheckOnInput: true });
      }
      return lease<Spawned>({ projectId: known().projectId }) as ProcessLease;
    },
    async channel(_have, signal, gen): Promise<AdmittedChannel> {
      // A harness without a message transport never comes up for delivery and is never handed a row (sendMessage refuses).
      if (transportOf(known()).messageTransport !== 'none') await untilDeliveryLive(sessionId, signal);
      opening = false;
      // A harness without status hooks never says when it is idle (the status writer publishes nothing for it).
      const signalsIdle = hasStatusSource({ runtime: 'pty', hooksKind: getPlugin(known().providerId).capabilities.hooks.kind });
      return lease({ gen, timing: declaredInjectionTiming(transportOf(known())), nativeSession: null, ...(signalsIdle ? {} : { noIdleSignal: true }) }) as AdmittedChannel;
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
    // A harness that never says it is idle may be in a turn now: its process is not replaced under it.
    dispatch: async (have, pending, ctx) => !ctx.steer && agentBusy ? { result: 'agent-busy' }
      : (!ctx.steer && !have.channel.noIdleSignal && connectionDriftAdmission(sessionId)) || dispatchPty(sessionId, read<Spawned>(have.process), known(), pending),
    onAgent: (_have, cb) => {
      agentBusy = false;
      return agentStatusWriter.on('agent:status', change => {
        if (change.sessionId !== sessionId) return;
        agentBusy = isAgentActive(change.reading);
        cb(agentBusy);
      });
    },
    async teardown(have) {
      clearDeliveryLive(sessionId);
      try {
        if (!have.process) return;
        const mount = resolveSession(read<Spawned>(have.process).projectId, sessionId);
        if (mount?.sessions.ownsSession(sessionId)) await mount.sessions.stopSession(sessionId);
      } finally {
        releasePtyEngine(sessionId);
        endSessionSandbox(sessionId, stages);
        if (opening) await releaseUnusedClaim(sessionId);
        if (first && ended) await releaseUnreportedClaim(sessionId);
        if (ended && row?.providerSessionId) await markLostRecord(sessionId, row.providerSessionId);
      }
    },
    onExit: (_have, cb) => onPtyEngineExit(sessionId, (exit): void => {
      ended = true;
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
      const sessions = mount?.sessions;
      if (!sessions?.sendMessage) throw new Error(`session ${sessionId} has no local-session message adapter`);
      const send = sessions.sendMessage.bind(sessions);
      // What waits for this terminal's next turn goes ahead of the row, as the router's injection does for its harnesses.
      let taken: typeof receipt = { status: 'not-ready' };
      await withDeferredMessagesBeforeAdmission(sessionId, message.text, async (text) => {
        taken = await send(row, { ...message, text });
        return taken.status === 'accepted'
          ? { declined: false, requestId: taken.nativeReceiptId ?? taken.messageId }
          : { declined: true, requestId: '' };
      });
      receipt = taken;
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
