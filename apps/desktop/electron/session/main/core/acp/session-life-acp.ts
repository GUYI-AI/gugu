import { connectionDriftAdmission } from '@main/core/agents/connection-launches';
import { deliveryPolicy } from '@gugu/core/local/delivery/policy';
import { anySignal } from '@gugu/core/shared/anySignal';
import { declaredInjectionTiming } from '@gugu/session-core/agents/plugins';
import { KeyedMutex } from '@gugu/session-core/lib';
import { withAbort } from '@gugu/session-shared/result';
import { resolveSessionpageSessionIntegration } from '@gugu/session-plugins/agents';
import { acpFailureReason, type StartSessionInput } from '@gugu/session-core/acp';
import type {
  AdmittedChannel, BoundIdentity, CapabilityGrant, ExitFact, Gen, Have, PlatformTicket, ProcessLease,
  ResolvedCli, StageName, StageOut, WorkspaceLease,
} from '@gugu/core/local/session-life/types';
import { persistedWorkspacePath, resolveWorkspace } from '@main/core/projects/utils';
import { RETIRED_REMOTE_WORKSPACE_MESSAGE } from '@main/core/workspaces/resolve-workspace-kind';
import { getSessions } from '@main/core/sessions/getSessions';
import { sessionService } from '@main/core/sessions/session-service';
import { recordRuntimeForkOwnership } from '@main/core/sessions/runtime-fork-ownership';
import type { LegAdapter, LegStartStep, PendingRow } from '../sessions/session-life-adapter';
import { forkStore, type RuntimeFork } from '../sessions/session-life-forks';
import { localAgentForSession } from '@main/core/sessionpage/sessionpage-session-agent';
import { acpAgentStatusBridge } from './agent-status-bridge';
import { sessionSandboxed } from './sandbox-plan';
import { endSessionSandbox, recordSessionSandbox } from '../../../../foundation/session-sandbox';
import type { EmdashSessionIdentity } from './emdash-mcp-injector';
import type { ClaudeReviewRunContext } from '../agents/claude-reviewer';
import { prepareEmdashPlatformSession, releaseEmdashPlatformSession, releaseEmdashPlatformSessionForClosure } from './emdash-platform-injector';
import { injectEmdashPromptDetached } from './inject-prompt';
import { invokesCommand } from '@gugu/session-core/acp/commands';
import { lookupHarnessModelCatalog } from '../agents/harness-model-catalog';
import {
  acpWorkerLease, callSessionStart, persistProviderSessionMissing, persistReturnedProviderSessionId,
  persistSessionMcpServers, provisionStartIdentity, readSessionInjectionFacts, stopAcpSessionAndSettle, withEmdashMcpInjection,
  withEmdashPlatformInjection, withHostResolvedCli,
} from './runtime-process/host';
import { resumeHistoryFacts } from './runtime-process/resume-history';
import { renderFirstTurn } from '@gugu/core/local/agent/firstTurnRender';
import { ACP_START_FAILED } from '@shared/core/sessions/session-life';
import { lifeStore } from '../sessions/session-pending';
import { sessionLifeSources } from '../sessions/session-life-host';
import { log } from '@main/lib/logger';
import { persistAcpStartResult } from './runtime-process/session-persistence-policy';

/**
 * The ACP leg owns one attempt and passes its stage leases through `have`. The channel is ready after SessionReady.
 * A runtime fork reads its parent's identity and mounts the parent's workspace, with a private grant and new provider session.
 */
type Row = Awaited<ReturnType<typeof getSessions>>[number];
type StartInput = { input: StartSessionInput };
type Facts = Awaited<ReturnType<typeof readSessionInjectionFacts>>;
type Lifecycle = 'fresh' | 'fork' | 'resume';
type Worker = Awaited<ReturnType<typeof acpWorkerLease>>;

// Branded leases: the reducer only carries them; their content belongs to this adapter.
type Workspace = { workspaceId: string; path: string };
type Capabilities = { injection: Awaited<ReturnType<typeof withEmdashMcpInjection<StartInput>>>; facts: Facts };
type Platform = { command: StartInput; injected: boolean; autoReview?: ClaudeReviewRunContext };
type Cli = { command: Parameters<Worker['client']['startSession']>[0] };
const lease = <T>(value: T) => value as unknown;
const read = <T>(value: object): T => value as T;
const piStartup = new KeyedMutex();
export const PI_STARTUP_TIMEOUT_MS = 90_000;

function lifecycleOf(row: Row, fork: RuntimeFork | null): Lifecycle {
  if (fork) return 'fork';
  return row.providerSessionId ? 'resume' : row.forkFromProviderSessionId ? 'fork' : 'fresh';
}

async function sessionRow(sessionId: string): Promise<Row> {
  const row = (await getSessions()).find(candidate => candidate.id === sessionId);
  if (!row) throw new Error(`Session ${sessionId} was not found`);
  if (row.runtime !== 'acp') throw new Error(`Session ${sessionId} is not an ACP session`);
  return row;
}

type AcpStages = { [K in StageName]: (have: Have<K>, signal: AbortSignal, gen: Gen) => Promise<StageOut[K]> };

interface AcpAttempt {
  readonly sessionId: string;
  readonly fork: RuntimeFork | null;
  readonly startup: ReturnType<typeof createAcpPiStartup>;
  row: Row | null;
  facts: Facts | null;
  identity: EmdashSessionIdentity | null;
  platformPreparation?: Promise<string | null>;
  lateTeardown?: Promise<void>;
  /** A close before the start answers belongs to that start's typed result. */
  starting?: Promise<boolean>;
  stopping: boolean;
  /** The agent refused a row as busy: the next summary that finds it ready says so again, changed or not. */
  refusedBusy: boolean;
  /** The current dispatch, settling to whether it lost its channel. */
  admitting?: Promise<boolean>;
}

export function createAcpLegAdapter(sessionId: string, fork: RuntimeFork | null): LegAdapter {
  const attempt: AcpAttempt = {
    sessionId, fork, startup: createAcpPiStartup(),
    row: null, facts: null, identity: null,
    stopping: false, refusedBusy: false,
  };
  const stages = createAcpStages(attempt);
  return {
    leg: 'acp',
    timing: 'next-tool-call',
    run: (at, have, ctx) => runAcpStage(attempt, stages, at, have, ctx),
    async dispatch(have, pending, ctx) {
      const admission = admitAcpPendingTurn(attempt, have, pending, ctx.steer);
      attempt.admitting = admission.then(result => result.result === 'channel-lost', () => false);
      return admission;
    },
    teardown: (have) => teardownAcpAttempt(attempt, have),
    closureDrain: () => drainAcpAttemptClosure(attempt),
    onExit: (have, cb) => watchAcpAttemptExit(attempt, have, cb),
    onStartStep: (cb) => watchAcpStartStep(sessionId, cb),
    onAgent: (_have, cb) => watchAcpAgent(attempt, cb),
  };
}

/** Busy while the runtime summary is anything but ready; a summary after a busy refusal re-reports idle. */
function watchAcpAgent(attempt: AcpAttempt, cb: (busy: boolean) => void): () => void {
  let busy: boolean | null = null;
  return acpAgentStatusBridge.watch(attempt.sessionId, summary => {
    if (!summary) return;
    const now = summary.lifecycle !== 'ready';
    if (now === busy && (now || !attempt.refusedBusy)) return;
    busy = now;
    if (!now) attempt.refusedBusy = false;
    cb(now);
  });
}

/**
 * The runtime summary's startProgress, the same summaries onExit watches: one report per step it enters. A summary
 * without one (the runtime drops it once the session is open) enters no step: the last one holds until the stage moves.
 */
function watchAcpStartStep(sessionId: string, cb: (step: LegStartStep) => void): () => void {
  let last: LegStartStep | null = null;
  return acpAgentStatusBridge.watch(sessionId, summary => {
    const progress = summary?.startProgress;
    if (!progress) return;
    const step = { at: progress.stage, since: progress.since };
    if (step.at === last?.at && step.since === last?.since) return;
    last = step;
    cb(step);
  });
}

function createAcpPiStartup() {
  const piDeadline = new AbortController();
  let releasePiStartup: (() => void) | undefined;
  let piMaterialization: Promise<void> | undefined;
  let piTimer: ReturnType<typeof setTimeout> | undefined;

  async function applyPiStartupConfig(apply: () => Promise<void>, signal: AbortSignal): Promise<void> {
    const release = await piStartup.acquire('acp', signal);
    if (signal.aborted) {
      release();
      signal.throwIfAborted();
    }
    releasePiStartup = release;
    piTimer = setTimeout(() => piDeadline.abort(new Error('Pi startup timed out')), PI_STARTUP_TIMEOUT_MS);
    // Teardown waits for any local write already in flight before the next startup rewrites settings.json.
    piMaterialization = Promise.resolve().then(apply);
    await piMaterialization;
  }

  function finishPiStartup(): void {
    const release = releasePiStartup;
    releasePiStartup = undefined;
    if (piTimer) clearTimeout(piTimer);
    if (release) void Promise.resolve(piMaterialization).then(release, release);
  }

  return { deadline: piDeadline.signal, apply: applyPiStartupConfig, finish: finishPiStartup };
}

function knownAcpRow(attempt: AcpAttempt): Row {
  if (!attempt.row) throw new Error('ACP stage ran before identity');
  return attempt.row;
}

function prepareAcpPlatform(attempt: AcpAttempt, cwd: string): void {
  const { sessionId, fork, facts } = attempt;
  // a session on its own model asks no ticket early
  if (!facts?.platformModel) return;
  const session = knownAcpRow(attempt);
  attempt.platformPreparation = prepareEmdashPlatformSession({ sessionId, ...(fork ? { sourceSessionId: fork.parentId } : {}),
    providerId: session.providerId, projectId: session.projectId, workspaceId: session.workspaceId!, cwd,
    lifecycle: lifecycleOf(session, fork), platformModel: facts.platformModel, agentDisplayName: facts.agentDisplayName });
  // The capabilities stage owns the error. Do not turn an early issue refusal into an unhandled rejection.
  void attempt.platformPreparation.catch(() => {});
}

async function acpStartInput(attempt: AcpAttempt, workspace: Workspace): Promise<StartInput> {
  const { sessionId, fork } = attempt;
  const { acpStartInputFor } = await import('./acp-start-input');
  const session = knownAcpRow(attempt);
  const input = acpStartInputFor(session, workspace.workspaceId, workspace.path);
  if (fork) return { input: { ...input, sessionId, sourceSessionId: fork.parentId,
    forkFromProviderSessionId: fork.forkFromProviderSessionId, providerSessionId: null } };
  /**
   * A billing-route switch left this conversation's native session to be forked onto the new route (descriptor
   * `sourceChangeSession: 'fork'`): the start forks it as the same agent instead of resuming it. Still a resume of this
   * conversation for everything else (identity, capabilities, history facts), so the lifecycle stays `resume`.
   */
  const source = session.forkOnStartProviderSessionId;
  if (source && source === session.providerSessionId) return { input: { ...input, forkFromProviderSessionId: source, forkKeepsAgent: true } };
  return { input: session.providerSessionId == null && session.forkFromProviderSessionId
    ? { ...input, forkFromProviderSessionId: session.forkFromProviderSessionId } : input };
}

async function bindAcpIdentity(attempt: AcpAttempt): Promise<BoundIdentity> {
  const { sessionId, fork } = attempt;
  const row = attempt.row = await sessionRow(fork?.parentId ?? sessionId);
  if (fork) {
    attempt.facts = await readSessionInjectionFacts({ sessionId, sourceSessionId: fork.parentId });
    const agentUserId = (await localAgentForSession(fork.parentId, process.env))?.gugu_user_id;
    if (!agentUserId) throw new Error(`Side chat ${sessionId}: its session ${fork.parentId} has no gugu identity`);
    const cwd = row.workspaceId ? persistedWorkspacePath(row.workspaceId) : null;
    if (!cwd) throw new Error(RETIRED_REMOTE_WORKSPACE_MESSAGE);
    prepareAcpPlatform(attempt, cwd);
    return { kind: 'bound', agentUserId };
  }
  if (!row.workspaceId) throw new Error(`Session ${sessionId} has no workspace`);
  // Read-only: the same path the workspace stage will mount (bootstrap mounts exactly this row's path), from its
  // persisted record. The in-memory registry holds it only once mounted: after a restart, a session no page has
  // opened is first started by a delivery, before anything mounted it.
  const cwd = persistedWorkspacePath(row.workspaceId);
  if (!cwd) throw new Error(RETIRED_REMOTE_WORKSPACE_MESSAGE);
  attempt.facts = await readSessionInjectionFacts({ sessionId });
  attempt.identity = await provisionStartIdentity({ sessionId, providerId: row.providerId, projectId: row.projectId, cwd }, lifecycleOf(row, null), attempt.facts);
  // A persisted session is never a runtime fork: no identity here means tombstoned or not provisionable.
  if (!attempt.identity) throw new Error(`Session ${sessionId} has no gugu identity and cannot be given one`);
  prepareAcpPlatform(attempt, cwd);
  return { kind: 'bound', agentUserId: attempt.identity.guguAgentUserId };
}

async function bindAcpCapabilities(attempt: AcpAttempt, have: Have<'capabilities'>, signal: AbortSignal): Promise<CapabilityGrant> {
  const { sessionId, fork } = attempt;
  if (!attempt.facts) throw new Error('ACP capabilities ran before identity');
  try {
    const command = await acpStartInput(attempt, read<Workspace>(have.workspace));
    // Pi reads shared settings.json at startup. The next writer waits until this adapter has read it.
    const apply = knownAcpRow(attempt).providerId === 'pi' ? (write: () => Promise<void>) => attempt.startup.apply(write, signal) : undefined;
    // The injector lands a still-queued first turn's gugu message; it only needs that row's text.
    const firstTurn = (fork ? forkStore : lifeStore).unaccepted(sessionId).find(row => row.turn.kind === 'chat-page-first-turn' && row.state === 'queued');
    const injection = await withEmdashMcpInjection(command, lifecycleOf(knownAcpRow(attempt), fork), attempt.facts, attempt.identity,
      firstTurn?.message.text, apply);
    return lease<Capabilities>({ injection, facts: attempt.facts }) as CapabilityGrant;
  } catch (error) {
    signal.throwIfAborted();
    // The ticket was asked first: when the backend is down both fail, and the ticket's reason (unreachable,
    // refused, membership) is the one the page can say and act on. A ticket that never answers keeps this start
    // waiting, as the platform stage would: visible, and a stop is not held by it (session-life untilAborted).
    const ticketFailure = attempt.platformPreparation ? await attempt.platformPreparation.then(() => null, (reason: unknown) => reason) : null;
    throw ticketFailure ?? error;
  }
}

function createAcpStages(attempt: AcpAttempt): AcpStages {
  const { sessionId, fork } = attempt;
  return {
    identity: () => bindAcpIdentity(attempt),
    async workspace(): Promise<WorkspaceLease> {
      const session = knownAcpRow(attempt);
      const mounted = await sessionService.ensureSessionMounted(fork?.parentId ?? sessionId);
      const workspace = await resolveWorkspace(session.projectId, mounted.workspaceId);
      if (!workspace) throw new Error(`Session ${sessionId} workspace is not mounted`);
      return lease<Workspace>({ workspaceId: mounted.workspaceId, path: workspace.path }) as WorkspaceLease;
    },
    async capabilities(have, signal) {
      // This stage gives the session its tools: from here until its plan is known (cli), a sandboxed one may call none.
      if (await sessionSandboxed(sessionId, fork?.parentId)) recordSessionSandbox(sessionId, 'starting', attempt);
      return bindAcpCapabilities(attempt, have, signal);
    },
    async platform(have): Promise<PlatformTicket> {
      // The model-access ticket issued since identity is waited for here, in the stage that is the model service: the
      // page says「正在连接咕咕模型服务」for exactly this wait, and a stop is not held by it (session-life).
      await attempt.platformPreparation;
      const { injection, facts: f } = read<Capabilities>(have.capabilities);
      const platform = await withEmdashPlatformInjection(
        injection.command, lifecycleOf(knownAcpRow(attempt), fork), f, injection.mcpServers, injection.sessionPrompt, injection.sessionMeta,
        injection.capabilitySpawnEnv, injection.capabilitySpawnArgs, injection.platformConfigured,
        injection.platformAccessSessionId, injection.platformModel,
      );
      return lease<Platform>({ command: platform.command, injected: platform.injected,
        ...(platform.autoReview ? { autoReview: platform.autoReview } : {}) }) as PlatformTicket;
    },
    async cli(have, signal): Promise<ResolvedCli> {
      const platform = read<Platform>(have.platform);
      const resolved = await withHostResolvedCli(platform.command, platform.autoReview, signal, platform.injected);
      recordSessionSandbox(sessionId, resolved.input.runContext.sandbox ?? 'open', attempt);
      const history = await resumeHistoryFacts(resolved.input, {});
      return lease<Cli>({ command: { ...resolved, input: { ...resolved.input, ...history } } }) as ResolvedCli;
    },
    process: async () => lease<Worker>(await acpWorkerLease(sessionId)) as ProcessLease,
    async channel(have, signal, gen): Promise<AdmittedChannel> {
      const admitted = admitAcpChannel(attempt, have, signal, gen);
      attempt.starting = admitted.then(() => true, () => false);
      return admitted;
    },
  };
}

async function admitAcpChannel(attempt: AcpAttempt, have: Have<'channel'>, signal: AbortSignal, gen: Gen): Promise<AdmittedChannel> {
  const { sessionId, fork } = attempt;
  const worker = read<Worker>(have.process);
  const { command } = read<Cli>(have.cli);
  const platformTicket = read<Platform>(have.platform).injected && !command.input.runContext.customModel;
  const result = await callSessionStart(() => worker.client.startSession(command), sessionId, platformTicket, command.input.providerId);
  if (knownAcpRow(attempt).providerId === 'pi') signal.throwIfAborted();
  attempt.startup.finish();
  await persistAcpStartResult(command.input, result, {
    persistReturnedProviderSessionId, persistProviderSessionMissing, recordRuntimeForkOwnership,
  });
  // The runtime's typed reason travels whole (in `data`): the task page turns it back into its specific
  // remedies (sign in, install, update, pick another model), the same as when a page started the runtime itself.
  // The engine no longer has the session's record: nothing retries this start on its own; new input checks again
  // whether the record is back.
  if (!result.success) {
    throw Object.assign(new Error(`ACP session ${sessionId} did not start: ${acpFailureReason(result.error)}`),
      { name: ACP_START_FAILED, data: JSON.stringify(result.error),
        ...(result.error.type === 'provider_session_missing' ? { awaitsPerson: true, recheckOnInput: true } : {}) });
  }
  const { injection, facts: f } = read<Capabilities>(have.capabilities);
  for (const notice of injection.notices ?? []) {
    void worker.client.announceSession({ sessionId, notice })
      .catch((error: unknown) => log.error('Session notice could not be announced', { sessionId, code: notice?.code, error: String(error) }));
  }
  void import('../asks/human-tool-wait').then(({ restoreHumanToolResults }) =>
    restoreHumanToolResults(sessionId, command.input.projectId, true))
    .catch((error: unknown) => log.error('Human tool results could not resume', { sessionId, error: String(error) }));
  void persistSessionMcpServers(sessionId, command.input.providerId, command.input.cwd, f.mcpDisabledServers, injection.extensionDelivery);
  const previous = fork ? null : knownAcpRow(attempt).providerSessionId ?? null;
  // A route-switch fork is a new native id carrying the conversation; how much of it the session itself says. Its
  // pending mark names the source id, which is no longer the recorded one, so it is spent (see routeSwitchForkSource).
  const nativeSession = previous === null ? null
    : command.input.forkKeepsAgent ? 'route-switched'
      : result.data.providerSessionId === previous ? 'preserved' : 'replaced';
  // Gugu's tools arrive only once this engine has connected and listed them (Antigravity): nothing is sent into the
  // channel before that. A stop ends the wait at once.
  if (injection.awaitToolsListed && !signal.aborted) {
    await Promise.race([injection.awaitToolsListed(),
      new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))]);
  }
  const timing = declaredInjectionTiming(resolveSessionpageSessionIntegration(knownAcpRow(attempt).providerId, 'acp'));
  return lease({ gen, timing, nativeSession }) as AdmittedChannel;
}

/** Whether `text` opens with a command this harness advertises (its probed catalog: what the composer offered). */
async function leadsWithHarnessCommand(providerId: string, text: string): Promise<boolean> {
  const { state } = providerId === 'codex'
    ? await (await import('../agents/codex-subscription-catalog')).lookupCodexFirstTurnCatalog()
    : await lookupHarnessModelCatalog(providerId, { leg: 'acp' });
  const commands = state.kind === 'ready' || state.kind === 'auth-required' ? state.commands ?? [] : [];
  // An empty list would fall back to "starts with a sigil", and a sentence that opens with a path is not a command.
  return commands.length > 0 && invokesCommand(text, commands);
}

type AcpAdmission = Awaited<ReturnType<typeof injectEmdashPromptDetached>>;
type AcpTurnBeside = Pick<NonNullable<Parameters<typeof injectEmdashPromptDetached>[2]>, 'attachments' | 'annotations' | 'pictureSizes'>;

async function admitAcpPendingTurn(attempt: AcpAttempt, have: StageOut, pending: PendingRow, steer: boolean): ReturnType<LegAdapter['dispatch']> {
  // A steer goes into the running turn, which keeps the engine it started on.
  const drift = steer ? null : connectionDriftAdmission(attempt.sessionId);
  if (drift) return drift;
  const delivery = pending.message.delivery;
  // What rides with the words: replayed images and comments (the files sent with the turn are linked in its words).
  const attachments: AcpTurnBeside = {
    ...(delivery?.attachments?.length ? { attachments: delivery.attachments } : {}),
    ...(delivery?.annotations?.length ? { annotations: delivery.annotations } : {}),
    ...(delivery?.pictureSizes ? { pictureSizes: delivery.pictureSizes } : {}),
  };
  let sent: AcpAdmission;
  switch (pending.turn.kind) {
    case 'prompt': sent = await sendAcpPrompt(attempt, pending, pending.turn, attachments, steer); break;
    case 'chat-page-first-turn': sent = await sendAcpFirstTurn(attempt, have, pending, attachments); break;
  }
  return acpDispatchReceipt(attempt, pending, sent);
}

function sendAcpPrompt(
  attempt: AcpAttempt,
  pending: PendingRow,
  turn: Extract<PendingRow['turn'], { kind: 'prompt' }>,
  attachments: AcpTurnBeside,
  steer: boolean,
): Promise<AcpAdmission> {
  const { sessionId } = attempt;
  const { delivery } = pending.message;
  const origin = turn.origin ?? delivery?.origin ?? deliveryPolicy(pending.sources).origin;
  // The host decided: steer goes into the running turn; nothing goes into the runtime's queue. Where the runtime cannot
  // take it now (an idle-only agent working, a steer while it cancels or compacts) it says busy, and the row waits for idle.
  return injectEmdashPromptDetached(sessionId, pending.message.text, {
    clientMessageId: pending.message.id,
    sentAt: pending.sentAt,
    ...(origin ? { origin } : {}),
    ...(steer ? { steerIfBusy: true } : {}),
    noQueue: true,
    ...(turn.hiddenContext ? { hiddenContext: turn.hiddenContext } : {}),
    ...(delivery?.coalesceKey ? { coalesceKey: delivery.coalesceKey } : {}),
    ...attachments,
  });
}

async function sendAcpFirstTurn(attempt: AcpAttempt, have: StageOut, pending: PendingRow, attachments: AcpTurnBeside): Promise<AcpAdmission> {
  const { sessionId } = attempt;
  const render = read<Capabilities>(have.capabilities).injection.firstTurn;
  if (!render) throw new Error(`Session ${sessionId}: the first turn's gugu message did not land in this attempt`);
  // An Agent card's opening harness command goes before its delivery envelope, which would turn it into text.
  if (render.kind === 'envelope' && await leadsWithHarnessCommand(knownAcpRow(attempt).providerId, pending.message.text)) {
    const command = await injectEmdashPromptDetached(sessionId, pending.message.text, {
      clientMessageId: `${pending.message.id}:command`, origin: 'manual', sentAt: pending.sentAt, noQueue: true });
    if (command.outcome !== 'started') return command;
    // Its envelope follows the command it opens with: queued straight behind it, the pair is one admission.
    const turn = renderFirstTurn(pending.message.text, render);
    const sent = await injectEmdashPromptDetached(sessionId, turn.text, { clientMessageId: pending.message.id, origin: turn.origin, sentAt: pending.sentAt, ...attachments });
    return sent.outcome === 'queued' ? { ...sent, outcome: 'started' } : sent;
  }
  const turn = renderFirstTurn(pending.message.text, render);
  return injectEmdashPromptDetached(sessionId, turn.text, { clientMessageId: pending.message.id, origin: turn.origin, sentAt: pending.sentAt, noQueue: true, ...attachments });
}

function acpDispatchReceipt(attempt: AcpAttempt, pending: PendingRow, sent: AcpAdmission): Awaited<ReturnType<LegAdapter['dispatch']>> {
  const { sessionId } = attempt;
  // missing: the runtime's typed refusal — its executor ended before admission (conversation_not_found), no byte was
  // taken (#552). Any other refusal throws: the prompt may have reached the worker, so it is the owner's exit (unknown).
  if (sent.outcome === 'missing') return { result: 'channel-lost', cause: { name: 'AcpSessionMissing', message: 'The ACP runtime has no such session' } };
  if (sent.outcome === 'declined') return { result: 'rejected-before-admission', cause: { name: 'AdmissionDeclined', message: sent.reason ?? 'The ACP runtime declined the prompt' } };
  if (sent.outcome === 'busy') { attempt.refusedBusy = true; return { result: 'agent-busy' }; }
  // Every host dispatch is noQueue: a prompt the runtime queued anyway is not one the agent took.
  if (sent.outcome === 'queued') throw new Error(`Session ${sessionId}: the ACP runtime queued a prompt it was told not to queue`);
  void sent.completion.then(result => {
    if (result.success || result.error.code === 'CANCELLED' || (attempt.stopping && result.error.code === 'DISCONNECTED')) return;
    log.error('ACP prompt completion failed', { sessionId, requestId: sent.turnId, error: result.error });
    // The row was accepted (its chats saw it read), so the chats it came from hear that its turn failed.
    void sessionLifeSources.reportTurnFailure(pending, result.error).catch((error: unknown) =>
      log.error('ACP turn failure could not be told to its source chats', { sessionId, requestId: sent.turnId, error: String(error) }));
  });
  return { result: 'accepted', nativeReceiptId: sent.turnId ?? null };
}

async function runAcpStage<K extends StageName>(attempt: AcpAttempt, stages: AcpStages, at: K, have: Have<K>, ctx: { gen: Gen; signal: AbortSignal }): Promise<StageOut[K]> {
  const pi = attempt.row?.providerId === 'pi' && at !== 'identity' && at !== 'workspace';
  const signal = pi ? anySignal([ctx.signal, attempt.startup.deadline]) : ctx.signal;
  signal.throwIfAborted();
  const stage = (stages[at] as (have: unknown, signal: AbortSignal, gen: Gen) => Promise<StageOut[typeof at]>)(have, signal, ctx.gen);
  return await (pi ? withAbort(stage, attempt.startup.deadline) : stage);
}

async function teardownAcpAttempt(attempt: AcpAttempt, have: Partial<StageOut>): Promise<void> {
  const { sessionId } = attempt;
  attempt.stopping = true;
  try {
    if (have.process || have.channel) {
      await stopAcpSessionAndSettle(have.process ? read<Worker>(have.process) : await acpWorkerLease(sessionId), sessionId);
    } else if (have.platform || (!attempt.platformPreparation && have.capabilities)) await releaseEmdashPlatformSession(sessionId);
    else if (attempt.platformPreparation) {
      // The attempt can stop before the platform stage took the ticket (its issue may still be out, or never answer):
      // settle only the generation this early operation owns, without waiting for it.
      attempt.lateTeardown = attempt.platformPreparation.then(generation => generation ? releaseEmdashPlatformSession(sessionId, generation) : undefined);
      void attempt.lateTeardown.catch((error: unknown) => log.warn('early platform preparation could not settle', { sessionId, error: String(error) }));
    }
  } finally {
    attempt.startup.finish();
    endSessionSandbox(sessionId, attempt);
  }
}

async function drainAcpAttemptClosure(attempt: AcpAttempt): Promise<void> {
  const { sessionId } = attempt;
  if (attempt.lateTeardown) await attempt.lateTeardown;
  if (!attempt.facts?.platformModel) return;
  const generation = await attempt.platformPreparation;
  if (!generation) throw new Error('Platform release is unconfirmed');
  await releaseEmdashPlatformSessionForClosure(sessionId, generation);
}

function watchAcpAttemptExit(attempt: AcpAttempt, have: Pick<StageOut, 'process'>, cb: (exit: ExitFact) => void): () => void {
  const { sessionId } = attempt;
  const worker = read<Worker>(have.process);
  let fired = false;
  const settle = (fact: ExitFact) => { if (!fired) { fired = true; cb(fact); } };
  // A session closing while a dispatch is out waits for that dispatch: a missing session closes too, and its receipt
  // already restarts this run (#552). The worker going away never waits: its transport closing rejects every call
  // still out (session-wire's onDisconnect), so that dispatch ends on its own.
  const exit = (fact: ExitFact) => {
    if (attempt.starting) void attempt.starting.then(admitted => { if (admitted) afterStart(fact); });
    else afterStart(fact);
  };
  const afterStart = (fact: ExitFact) => {
    if (attempt.admitting) void attempt.admitting.then(lost => { if (!lost) settle(fact); });
    else settle(fact);
  };
  const gone = (message: string): ExitFact => ({ cause: { name: 'AcpSessionGone', message }, code: null, signal: null });
  const offWorker = worker.onGone(cause => settle({ ...gone(cause), processExited: true }));
  // Only a summary this attempt has seen alive counts: a stale lost/closed of an earlier attempt is not this exit.
  let alive = false;
  const offSummary = acpAgentStatusBridge.watch(sessionId, summary => {
    if (summary && summary.lifecycle !== 'lost' && summary.lifecycle !== 'closed') { alive = true; return; }
    if (!alive) return;
    // Our own stop also ends here; Life ignores it while stopping (state + generation).
    const failure = summary?.failure;
    if (!failure) return exit(gone(summary ? `ACP session ${summary.lifecycle}` : 'ACP session left the runtime'));
    exit({ cause: { name: failure.kind, message: failure.message },
      ...(failure.kind === 'adapter-exit' ? { processExited: true as const } : {}),
      code: 'exitCode' in failure ? failure.exitCode : null,
      signal: 'signal' in failure ? failure.signal ?? null : null });
  });
  return () => { offWorker(); offSummary(); };
}
