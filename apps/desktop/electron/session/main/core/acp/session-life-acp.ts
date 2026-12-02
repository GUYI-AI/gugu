import { turnFileText } from '../session-timeline/turn-files';
import { firstTurnPlacement } from '../sessions/first-turn-placement';
import { anySignal } from '@gugu/core/shared/anySignal';
import { isHumanDmDelivery } from '@gugu/core/local/agent/deliveryEnvelope';
import { declaredInjectionTiming } from '@gugu/session-core/agents/plugins';
import { KeyedMutex } from '@gugu/session-core/lib';
import { resolveSessionpageSessionIntegration } from '@gugu/session-plugins/agents';
import type { StartSessionInput } from '@gugu/session-core/acp';
import { isAgentHomeImportCode } from '@gugu/session-core/workspace-server/agent-config';
import type {
  AdmittedChannel, BoundIdentity, CapabilityGrant, ExitFact, Gen, Have, PlatformTicket, ProcessLease,
  ResolvedCli, StageName, StageOut, WorkspaceLease,
} from '@gugu/core/local/session-life/types';
import { persistedWorkspacePath, resolveWorkspace } from '@main/core/projects/utils';
import { RETIRED_REMOTE_WORKSPACE_MESSAGE } from '@main/core/workspaces/resolve-workspace-kind';
import { getSessions } from '@main/core/sessions/getSessions';
import { sessionService } from '@main/core/sessions/session-service';
import { recordRuntimeForkOwnership } from '@main/core/sessions/runtime-fork-ownership';
import type { LegAdapter, PendingRow } from '../sessions/session-life-adapter';
import type { RuntimeFork } from '../sessions/session-life-forks';
import { localAgentForSession } from '@main/core/sessionpage/sessionpage-session-agent';
import { acpAgentStatusBridge } from './agent-status-bridge';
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
import { forkStore } from '../sessions/session-life-forks';
import { log } from '@main/lib/logger';
import { persistAcpStartResult } from './runtime-process/session-persistence-policy';

/**
 * The ACP leg of session-life. One instance per attempt: what a stage learned (the provisioned identity, the
 * injected start command) stays private to this attempt and reaches later stages only through `have`.
 *
 * Stage → existing operation:
 *   identity     the single ACP identity step (provisionStartIdentity)
 *   workspace    mount the session's workspace
 *   capabilities session facts + capability injection (consumes the identity, never provisions)
 *   platform     platform model ticket (none when the capability step already pinned it)
 *   cli          host-resolved CLI + resume history
 *   process      the ACP worker lease
 *   channel      this attempt's startSession returned: the worker answers only after SessionReady
 *
 * A runtime fork (side chat, `fork` given) is the same leg over its parent's record: identity is the parent's binding
 * (read only; the fork's grant stays private, as the injector gives every runtime fork), the workspace is the parent's,
 * and it has no provider session of its own — it branches from the parent's.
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

function beforeStartupDeadline<T>(work: Promise<T>, deadline: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const expired = () => reject(deadline.reason);
    if (deadline.aborted) expired();
    else deadline.addEventListener('abort', expired, { once: true });
    const detach = () => deadline.removeEventListener('abort', expired);
    void work.then(value => { detach(); resolve(value); }, (error: unknown) => { detach(); reject(error); });
  });
}

/**
 * A billing-route switch left this conversation's native session to be forked onto the new route (descriptor
 * `sourceChangeSession: 'fork'`): the start forks it as the same agent instead of resuming it. Still a resume of this
 * conversation for everything else (identity, capabilities, history facts), so the lifecycle stays `resume`.
 */
function routeSwitchForkSource(row: Row): string | undefined {
  // Valid only while it names the recorded session: once the fork's new id is written, the mark is spent.
  const pending = row.forkOnStartProviderSessionId;
  return pending && pending === row.providerSessionId ? pending : undefined;
}

function lifecycleOf(row: Row, fork: RuntimeFork | null): Lifecycle {
  if (fork) return 'fork';
  if (row.providerSessionId) return 'resume';
  return row.forkFromProviderSessionId ? 'fork' : 'fresh';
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
  platformPreparation: Promise<string | null> | null;
  lateTeardown: Promise<void> | null;
  /** A close before the start answers belongs to that start's typed result. */
  starting: Promise<boolean> | null;
  stopping: boolean;
  /** The rows already waiting at admission are separate turns, even for a next-tool-call harness. */
  backlogThrough: number | null;
  /** The current dispatch, settling to whether it lost its channel. */
  admitting: Promise<boolean> | null;
}

export function createAcpLegAdapter(sessionId: string, fork: RuntimeFork | null): LegAdapter {
  const attempt: AcpAttempt = {
    sessionId, fork, startup: createAcpPiStartup(),
    row: null, facts: null, identity: null,
    platformPreparation: null, lateTeardown: null,
    starting: null, stopping: false, backlogThrough: null, admitting: null,
  };
  const stages = createAcpStages(attempt);
  return {
    leg: 'acp',
    timing: 'next-tool-call',
    run(at, have, ctx) {
      return runAcpStage(attempt, stages, at, have, ctx);
    },
    async dispatch(have, pending, ctx) {
      const admission = admitAcpPendingTurn(attempt, have, pending, ctx.signal);
      attempt.admitting = admission.then(result => result.result === 'channel-lost', () => false);
      return admission;
    },
    teardown: (have) => teardownAcpAttempt(attempt, have),
    closureDrain: () => drainAcpAttemptClosure(attempt),
    onExit: (have, cb) => watchAcpAttemptExit(attempt, have, cb),
  };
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
  const { sessionId, fork } = attempt;
  if (!attempt.facts?.platformModel) return;
  const session = knownAcpRow(attempt);
  attempt.platformPreparation = prepareEmdashPlatformSession({ sessionId, ...(fork ? { sourceSessionId: fork.parentId } : {}),
    providerId: session.providerId, projectId: session.projectId, workspaceId: session.workspaceId!, cwd,
    lifecycle: lifecycleOf(session, fork), platformModel: attempt.facts!.platformModel, agentDisplayName: attempt.facts!.agentDisplayName });
  // The capabilities stage owns the error. Do not turn an early issue refusal into an unhandled rejection.
  void attempt.platformPreparation.catch(() => {});
}

async function acpStartInput(attempt: AcpAttempt, workspace: Workspace): Promise<StartInput> {
  const { sessionId, fork } = attempt;
  const { acpStartInputFor } = await import('./acp-start-input');
  const session = knownAcpRow(attempt);
  if (fork) {
    return { input: { ...acpStartInputFor(session, workspace.workspaceId, workspace.path), sessionId,
      sourceSessionId: fork.parentId, forkFromProviderSessionId: fork.forkFromProviderSessionId, providerSessionId: null } } as StartInput;
  }
  // Not yet claimed by a first start: a pending persistent fork rides on it. The creation turns are pending
  // rows (one queue), never part of the start.
  const unclaimed = session.providerSessionId == null;
  const forkSource = routeSwitchForkSource(session);
  return {
    input: {
      ...acpStartInputFor(session, workspace.workspaceId, workspace.path),
      ...(unclaimed && session.forkFromProviderSessionId ? { forkFromProviderSessionId: session.forkFromProviderSessionId } : {}),
      ...(forkSource ? { forkFromProviderSessionId: forkSource, forkKeepsAgent: true } : {}),
    },
  } as StartInput;
}

async function bindAcpIdentity(attempt: AcpAttempt): Promise<BoundIdentity> {
  const { sessionId, fork } = attempt;
  if (fork) {
    attempt.row = await sessionRow(fork.parentId);
    attempt.facts = await readSessionInjectionFacts({ sessionId, sourceSessionId: fork.parentId });
    const agentUserId = (await localAgentForSession(fork.parentId, process.env))?.gugu_user_id;
    if (!agentUserId) throw new Error(`Side chat ${sessionId}: its session ${fork.parentId} has no gugu identity`);
    const cwd = attempt.row.workspaceId ? persistedWorkspacePath(attempt.row.workspaceId) : null;
    if (!cwd) throw new Error(RETIRED_REMOTE_WORKSPACE_MESSAGE);
    prepareAcpPlatform(attempt, cwd);
    return { kind: 'bound', agentUserId };
  }
  attempt.row = await sessionRow(sessionId);
  if (!attempt.row.workspaceId) throw new Error(`Session ${sessionId} has no workspace`);
  // Read-only: the same path the workspace stage will mount (bootstrap mounts exactly this row's path), from its
  // persisted record. The in-memory registry holds it only once mounted: after a restart, a session no page has
  // opened is first started by a delivery, before anything mounted it.
  const cwd = persistedWorkspacePath(attempt.row.workspaceId);
  if (!cwd) throw new Error(RETIRED_REMOTE_WORKSPACE_MESSAGE);
  attempt.facts = await readSessionInjectionFacts({ sessionId });
  attempt.identity = await provisionStartIdentity({ sessionId, providerId: attempt.row.providerId, projectId: attempt.row.projectId, cwd }, lifecycleOf(attempt.row, null), attempt.facts);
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
      firstTurn?.message.text, firstTurn?.message.delivery?.files, apply);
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
    capabilities: (have, signal) => bindAcpCapabilities(attempt, have, signal),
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
    async cli(have): Promise<ResolvedCli> {
      const platform = read<Platform>(have.platform);
      const resolved = await withHostResolvedCli(platform.command, platform.autoReview);
      const history = await resumeHistoryFacts(resolved.input, {});
      return lease<Cli>({ command: { ...resolved, input: { ...resolved.input, ...history } } }) as ResolvedCli;
    },
    async process(): Promise<ProcessLease> {
      return lease<Worker>(await acpWorkerLease()) as ProcessLease;
    },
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
  const platformTicket = read<Platform>(have.platform).injected && !command.input.runContext?.customModel;
  const result = await callSessionStart(() => worker.client.startSession(command), sessionId, platformTicket, command.input.providerId);
  if (knownAcpRow(attempt).providerId === 'pi') signal.throwIfAborted();
  attempt.startup.finish();
  await persistAcpStartResult(command.input, result, {
    persistReturnedProviderSessionId, persistProviderSessionMissing, recordRuntimeForkOwnership,
  });
  // The runtime's typed reason travels whole (in `data`): the task page turns it back into its specific
  // remedies (sign in, install, update, pick another model), the same as when a page started the runtime itself.
  if (!result.success) {
    // The engine no longer has the session's record: no retry of the same start can bring it back, so later input
    // waits for the person (a new engine session, or their retry once the record is back).
    throw Object.assign(new Error(`ACP session ${sessionId} did not start: ${result.error.message ?? result.error.type}`),
      { name: ACP_START_FAILED, data: JSON.stringify(result.error),
        ...(result.error.type === 'provider_session_missing' ? { awaitsPerson: true } : {}) });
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
  const waiting = (fork ? forkStore : lifeStore).pending(sessionId);
  attempt.backlogThrough = Math.max(-1, ...waiting.queued, ...waiting.dispatching);
  return lease({ gen, timing: 'next-tool-call', nativeSession }) as AdmittedChannel;
}

/** Whether `text` opens with a command this harness advertises (its probed catalog: what the composer offered). */
async function leadsWithHarnessCommand(providerId: string, text: string): Promise<boolean> {
  const { state } = await lookupHarnessModelCatalog(providerId, { leg: 'acp' });
  const commands = state.kind === 'ready' || state.kind === 'auth-required' ? state.commands ?? [] : [];
  // An empty list would fall back to "starts with a sigil", and a sentence that opens with a path is not a command.
  return commands.length > 0 && invokesCommand(text, commands);
}

type AcpAdmission = Awaited<ReturnType<typeof injectEmdashPromptDetached>>;
type AcpTurnFiles = Pick<NonNullable<Parameters<typeof injectEmdashPromptDetached>[2]>, 'attachments' | 'files' | 'annotations'>;

async function admitAcpPendingTurn(attempt: AcpAttempt, have: StageOut, pending: PendingRow, signal: AbortSignal): ReturnType<LegAdapter['dispatch']> {
  const { sessionId } = attempt;
  const delivery = pending.message.delivery;
  const stopped = { result: 'rejected-before-admission', cause: { name: 'AdmissionCancelled', message: 'The session stopped before dispatch' } } as const;
  // A new task's first turn is queued before its files have landed in the agent's folder: preparing them starts by
  // waiting for the page that is placing them (#2558).
  const placing = delivery?.files?.length ? firstTurnPlacement(sessionId, signal) : null;
  if (placing) {
    await placing;
    if (signal.aborted) return stopped;
  }
  const turn = delivery?.files?.length ? await turnFileText(sessionId, delivery.files, true, delivery.attachments) : null;
  // A stop during file preparation still precedes every provider byte. Use Life's existing refusal receipt.
  if (signal.aborted) return stopped;
  const attachments = acpTurnFiles(delivery, turn);
  let sent: AcpAdmission;
  switch (pending.turn.kind) {
    case 'prompt':
      sent = await sendAcpPrompt(attempt, pending, pending.turn, delivery, attachments);
      break;
    case 'chat-page-first-turn':
      sent = await sendAcpFirstTurn(attempt, have, pending, attachments);
      break;
  }
  return acpDispatchReceipt(attempt, pending, sent);
}

function acpTurnFiles(delivery: PendingRow['message']['delivery'], turn: Awaited<ReturnType<typeof turnFileText>> | null): AcpTurnFiles {
  const images = [...(delivery?.attachments ?? []), ...(turn?.images ?? [])];
  return { ...(images.length ? { attachments: images } : {}), ...(turn?.files?.length ? { files: turn.files } : {}),
    ...(delivery?.annotations?.length ? { annotations: delivery.annotations } : {}) };
}

function sendAcpPrompt(
  attempt: AcpAttempt,
  pending: PendingRow,
  turn: Extract<PendingRow['turn'], { kind: 'prompt' }>,
  delivery: PendingRow['message']['delivery'],
  attachments: AcpTurnFiles,
): Promise<AcpAdmission> {
  const { sessionId } = attempt;
  // The row carries the sender's choice; an envelope's own origin is still read from its text.
  const origin = turn.origin ?? delivery?.origin;
  // A delivery into a harness that takes input at its next tool call steers the running turn, unless the
  // sender asked to queue or it is a person's own DM (moved here from the old ACP delivery target, #4708).
  const backlog = attempt.backlogThrough !== null && pending.seq <= attempt.backlogThrough;
  const steerIfBusy = delivery?.steerIfBusy || (!backlog && !delivery?.queue && !isHumanDmDelivery(pending.message.text)
    && declaredInjectionTiming(resolveSessionpageSessionIntegration(knownAcpRow(attempt).providerId, 'acp')) === 'next-tool-call');
  return injectEmdashPromptDetached(sessionId, pending.message.text, {
    clientMessageId: pending.message.id,
    sentAt: pending.sentAt,
    ...(origin ? { origin } : {}),
    ...(steerIfBusy ? { steerIfBusy: true } : {}),
    ...(turn.hiddenContext ? { hiddenContext: turn.hiddenContext } : {}),
    ...(delivery?.coalesceKey ? { coalesceKey: delivery.coalesceKey } : {}),
    ...attachments,
  });
}

async function sendAcpFirstTurn(attempt: AcpAttempt, have: StageOut, pending: PendingRow, attachments: AcpTurnFiles): Promise<AcpAdmission> {
  const { sessionId } = attempt;
  const render = read<Capabilities>(have.capabilities).injection.firstTurn;
  if (!render) throw new Error(`Session ${sessionId}: the first turn's gugu message did not land in this attempt`);
  // gugu-dev#1644: an Agent card's first sentence that is one of the harness's commands (`/goal …`) runs as that
  // command. Inside the card's delivery envelope it would only be words to the agent, so the command goes first on
  // its own, and the envelope (the card, and where to answer) follows it as the next input. The card itself and
  // the delivery contract are unchanged.
  if (render.kind === 'envelope' && await leadsWithHarnessCommand(knownAcpRow(attempt).providerId, pending.message.text)) {
    const command = await injectEmdashPromptDetached(sessionId, pending.message.text, {
      clientMessageId: `${pending.message.id}:command`, origin: 'manual', sentAt: pending.sentAt });
    if (command.outcome === 'declined' || command.outcome === 'missing') return command;
  }
  const turn = renderFirstTurn(pending.message.text, render);
  return injectEmdashPromptDetached(sessionId, turn.text, { clientMessageId: pending.message.id, origin: turn.origin, sentAt: pending.sentAt, ...attachments });
}

function acpDispatchReceipt(attempt: AcpAttempt, pending: PendingRow, sent: AcpAdmission): Awaited<ReturnType<LegAdapter['dispatch']>> {
  const { sessionId } = attempt;
  // missing: the runtime's typed refusal — its executor ended before admission (conversation_not_found), no byte was
  // taken (#552). Any other refusal throws: the prompt may have reached the worker, so it is the owner's exit (unknown).
  if (sent.outcome === 'missing') return { result: 'channel-lost', cause: { name: 'AcpSessionMissing', message: 'The ACP runtime has no such session' } };
  if (sent.outcome === 'declined') return { result: 'rejected-before-admission', cause: { name: 'AdmissionDeclined', message: sent.reason ?? 'The ACP runtime declined the prompt' } };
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
  try {
    const stage = (stages[at] as (have: unknown, signal: AbortSignal, gen: Gen) => Promise<StageOut[typeof at]>)(have, signal, ctx.gen);
    return await (pi ? beforeStartupDeadline(stage, attempt.startup.deadline) : stage);
  } catch (error) {
    if (error instanceof Error && 'code' in error && isAgentHomeImportCode(error.code)) {
      const cause = { name: error.name, message: error.code, code: error.code };
      throw Object.assign(new Error(error.code), { name: ACP_START_FAILED, data: JSON.stringify({ type: 'spawn_failed', cause }) });
    }
    throw error;
  }
}

async function teardownAcpAttempt(attempt: AcpAttempt, have: Partial<StageOut>): Promise<void> {
  const { sessionId } = attempt;
  attempt.stopping = true;
  try {
    if (have.process || have.channel) {
      await stopAcpSessionAndSettle(have.process ? read<Worker>(have.process) : await acpWorkerLease(), sessionId);
    } else if (have.platform) await releaseEmdashPlatformSession(sessionId);
    else if (attempt.platformPreparation) {
      // The attempt can stop before the platform stage took the ticket (its issue may still be out, or never answer):
      // settle only the generation this early operation owns, without waiting for it.
      attempt.lateTeardown = attempt.platformPreparation.then(generation => generation ? releaseEmdashPlatformSession(sessionId, generation) : undefined);
      void attempt.lateTeardown.catch((error: unknown) => log.warn('early platform preparation could not settle', { sessionId, error: String(error) }));
    } else if (have.capabilities) await releaseEmdashPlatformSession(sessionId); // a session on its own model asks no ticket early
  } finally {
    attempt.startup.finish();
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
    if (!summary) { if (alive) exit(gone('ACP session left the runtime')); return; }
    if (summary.lifecycle !== 'lost' && summary.lifecycle !== 'closed') { alive = true; return; }
    if (!alive) return;
    // Our own stop also ends here; Life ignores it while stopping (state + generation).
    exit(summary.failure
      ? { ...(summary.failure.kind === 'adapter-exit' ? { processExited: true as const } : {}),
        cause: { name: summary.failure.kind, message: summary.failure.message },
        code: 'exitCode' in summary.failure ? summary.failure.exitCode : null,
        signal: 'signal' in summary.failure ? summary.failure.signal ?? null : null }
      : gone(`ACP session ${summary.lifecycle}`));
  });
  return () => { offWorker(); offSummary(); };
}
