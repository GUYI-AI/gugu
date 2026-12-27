import type {
  AcpPermissionRequest,
  AcpRuntimeError,
  AdapterExit,
  PromptInput,
  QueuedPrompt,
  QueuedPromptEdit,
  SessionLifecycle,
  SessionFailure,
  SessionState,
  LastTurnOutcome,
  StopReason,
} from '@gugu/session-core/acp';
import { acpErr } from '@gugu/session-core/acp';
import type { Result } from '@gugu/session-shared';
import { ok } from '@gugu/session-shared';

/**
 * 会话的状态。`working` = agent 在干活,谁开的工都一样;它从哪来由 cell 在边界上定(agent 自报的
 * `state_update`,不报的家用「prompt 请求还没答」)。❌ 这里没有「轮」:决定排队、插话、取消、
 * 抽干的只有这个状态(owner 10-10,#7087)。
 */
type SessionPhase =
  | { kind: 'starting' }
  | { kind: 'replaying' }
  | { kind: 'ready' }
  | { kind: 'working' }
  | { kind: 'cancelling' }
  | { kind: 'lost'; failure: SessionFailure }
  | { kind: 'closed'; exitCode: number | null };

export interface SessionMachineContext {
  /** A dispatched input is awaiting its first foreground event; it reserves admission only. */
  dispatchPending?: boolean;
  modeIds?: readonly string[];
  configOptionIds?: readonly string[];
}

function emptySessionMachineContext(): SessionMachineContext {
  return { modeIds: [], configOptionIds: [] };
}

function phaseToLifecycle(phase: SessionPhase): SessionLifecycle {
  return phase.kind;
}

/**
 * 「引擎怎么没的」这句话的**唯一**写入者。
 *
 * ⚠️ 被 SIGKILL 的进程 `exitCode` 是 null、`signal` 才是 `SIGKILL` ⇒ 只看退出码时,
 * 这句话会退化成一句没有任何信息的「ACP adapter exited unexpectedly」。信号在连接层
 * 一直都有,只是没走到这里(#5858)。
 */
function adapterExitFailure(exit: AdapterExit, state: SessionMachineState, promptInFlight: boolean): SessionFailure {
  const how = exit.exitCode !== null
    ? ` (code ${exit.exitCode})`
    : exit.signal
      ? ` (signal ${exit.signal})`
      : '';
  return {
    kind: 'adapter-exit',
    // Capture this before ProcessClosed replaces the phase and drains permission requests.
    interruptedWork: promptInFlight || state.phase.kind !== 'ready' || state.pendingPermissions.length > 0
      || state.queuedPrompts.length > 0 || state.backgroundAgentCount > 0 || state.backgroundCommandTaskIds.length > 0,
    exitCode: exit.exitCode,
    signal: exit.signal,
    message: `ACP adapter exited unexpectedly${how}`,
  };
}

interface SessionMachineState {
  readonly sessionId: string;
  readonly phase: SessionPhase;
  readonly failure: SessionFailure | null;
  readonly pendingPermissions: readonly AcpPermissionRequest[];
  readonly lastStopReason: StopReason | null;
  readonly lastTurnOutcome: LastTurnOutcome;
  readonly queuedPrompts: readonly QueuedPrompt[];
  readonly backgroundAgentCount: number;
  /**
   * 还在跑的后台命令的任务 id(`runningBackgroundCommands` 的结果):只给状态读,不让会话变忙、也不开取消
   * (命令在自己的卡上停)。`backgroundCommandCount` 是它的长度,在投影里算 —— ❌ 另存一个数。
   */
  readonly backgroundCommandTaskIds: readonly string[];
  /** The owner is holding the queue: no event takes anything out of it. */
  readonly queueHeld: boolean;
}

function initialMachineState(sessionId: string): SessionMachineState {
  return {
    sessionId,
    phase: { kind: 'starting' },
    failure: null,
    pendingPermissions: [],
    lastStopReason: null,
    lastTurnOutcome: 'none',
    queuedPrompts: [],
    backgroundAgentCount: 0,
    backgroundCommandTaskIds: [],
    queueHeld: false,
  };
}

export type Command =
  | {
      type: 'Prompt';
      prompt: QueuedPrompt;
      steerIfBusy?: boolean;
      /** Refuse (`session_busy`) instead of queueing: the caller keeps the input until the agent is idle. */
      noQueue?: boolean;
    }
  | { type: 'QueuePrompt'; prompt: QueuedPrompt; retainIdentity?: boolean }
  | { type: 'ReserveQueuedPrompt'; id: string }
  | { type: 'ReleaseQueuedPrompt'; id: string; accepted: boolean }
  | { type: 'Cancel' }
  | { type: 'EditQueuedPrompt'; id: string; input: PromptInput; updatedAt: number; queueEdit?: QueuedPromptEdit | null }
  | { type: 'RemoveQueuedPrompt'; id: string }
  | { type: 'ReorderQueue'; ids: readonly string[] }
  | { type: 'ResolvePermission'; requestId: string; optionId: string }
  | { type: 'SetMode'; modeId: string }
  | { type: 'SetConfigOption'; configId: string; value: string };

export type DomainEvent =
  | { type: 'ReplayStarted' }
  | { type: 'ReplayEnded'; status: 'complete' | 'error' | 'cancelled' }
  /** #7223 重放没发生(引擎没有这条,这一次改走 session/new):回到 starting,排着的话留给 SessionReady 抽干。 */
  | { type: 'ReplayAbandoned' }
  | { type: 'SessionReady' }
  | { type: 'SessionLoaded' }
  | { type: 'PromptStarted'; prompt: QueuedPrompt }
  /** Provider refused before any update; no work outcome or transcript exists. */
  | { type: 'PromptRefused' }
  | { type: 'PromptSteered'; prompt: QueuedPrompt }
  | { type: 'PromptQueued'; prompt: QueuedPrompt; retainIdentity?: boolean }
  | { type: 'QueuedPromptReserved'; id: string }
  | { type: 'QueuedPromptReleased'; id: string; accepted: boolean }
  | { type: 'QueuedPromptEdited'; id: string; input: PromptInput; updatedAt: number; queueEdit?: QueuedPromptEdit | null }
  | { type: 'QueuedPromptRemoved'; id: string }
  | { type: 'QueueReordered'; ids: readonly string[] }
  /** agent 开始干活(ready → working)。 */
  | { type: 'WorkStarted' }
  /** agent 停下了(working/cancelling → ready):记下怎么停的,抽干队列。 */
  | { type: 'WorkEnded'; outcome: TurnOutcome; dequeueQueuedPrompt?: boolean }
  | { type: 'AgentsChanged'; runningCount: number; dequeueQueuedPrompt?: boolean }
  | { type: 'BackgroundCommandsChanged'; taskIds: readonly string[] }
  | { type: 'CancellationRequested' }
  | { type: 'PermissionRequested'; request: AcpPermissionRequest }
  | { type: 'PermissionResolved'; requestId: string }
  /** A live setting was confirmed; release prompts held at the next-turn barrier. */
  | { type: 'AdmissionReady' }
  | { type: 'ProcessClosed'; exit: AdapterExit; abnormal?: boolean; promptInFlight?: boolean };

export type TurnOutcome = { kind: 'stopped'; stopReason: StopReason } | { kind: 'errored' };

export type Effect =
  | { type: 'state' }
  | { type: 'permissionRequest'; request: AcpPermissionRequest }
  | { type: 'permissionResolved'; requestId: string; cancelled: boolean }
  | { type: 'closed'; exitCode: number | null }
  | { type: 'agentEvent'; phase: 'start' | 'stop' | 'error' }
  | { type: 'settleAgents'; scope: 'turn' | 'all'; status: 'completed' | 'failed' }
  | { type: 'sendPrompt'; sources: readonly QueuedPrompt[] }
  | { type: 'promptSteered'; prompt: QueuedPrompt }
  /** 这一句现在就发(会话空闲)。开不开工由 agent 的状态说,不由这里说。 */
  | { type: 'promptStarted'; prompt: QueuedPrompt }
  | { type: 'warn'; message: string };

function decide(
  s: SessionMachineState,
  cmd: Command,
  ctx: SessionMachineContext = emptySessionMachineContext()
): Result<DomainEvent[], AcpRuntimeError> {
  switch (cmd.type) {
    case 'Prompt':
      return decidePrompt(s, cmd, ctx);

    case 'QueuePrompt':
      return ok([{ type: 'PromptQueued', prompt: cmd.prompt, ...(cmd.retainIdentity ? { retainIdentity: true } : {}) }]);

    case 'ReserveQueuedPrompt':
      return decideQueueReservation(s, cmd);

    case 'ReleaseQueuedPrompt':
      return ok([{ type: 'QueuedPromptReleased', id: cmd.id, accepted: cmd.accepted }]);

    case 'Cancel':
      if (s.phase.kind !== 'working' && s.backgroundAgentCount === 0) {
        return ok([]);
      }
      return ok([{ type: 'CancellationRequested' }]);

    case 'EditQueuedPrompt':
      return decideQueueEdit(s, cmd);

    case 'RemoveQueuedPrompt':
      return decideQueueRemoval(s, cmd);

    case 'ReorderQueue':
      return decideQueueReorder(s, cmd);

    case 'ResolvePermission':
      if (!s.pendingPermissions.some((p) => p.requestId === cmd.requestId)) {
        return acpErr.invalidState(`No pending permission request with id '${cmd.requestId}'`);
      }
      return ok([{ type: 'PermissionResolved', requestId: cmd.requestId }]);

    case 'SetMode':
      return decideMode(s, cmd, ctx);

    case 'SetConfigOption':
      if (!ctx.configOptionIds?.includes(cmd.configId)) {
        return acpErr.setConfigFailed({
          name: 'Error',
          message: `Config option '${cmd.configId}' is not known`,
        });
      }
      return ok([]);
  }
}

function decidePrompt(
  s: SessionMachineState,
  cmd: Extract<Command, { type: 'Prompt' }>,
  ctx: SessionMachineContext,
): Result<DomainEvent[], AcpRuntimeError> {
  // 「忙」只看 agent 在不在干活;只剩后台是 park,新来的一句直接发,不排到后台跑完。
  if (isBusy(s) || (s.phase.kind === 'ready' && ctx.dispatchPending)) {
    // spec session-injection(next-tool-call 档的 mid-turn 支):忙时把同一条标准 session/prompt
    // **立即**发进当前 turn,❌ 不落 PromptQueued(那正是曾把 opencode 挡成 idle-only 的那道闸)。
    // 单线程 decide 里判定 = 原子;只有会话上那家 harness 声明了 next-tool-call 的调用方才会带这个旗。
    // ⚠️ 正在取消时没有活可折进去(#4708 review):这时 steer 只会把字节交给一条
    // 正被打断的 RPC;改落队列,取消完成的 WorkEnded 会一次抽干 —— 模型仍然看得见,只是等取消落定。
    if (cmd.steerIfBusy && s.phase.kind !== 'cancelling') {
      return ok([{ type: 'PromptSteered', prompt: cmd.prompt }]);
    }
    if (cmd.noQueue) return acpErr.sessionBusy('The agent is working');
    return ok([{ type: 'PromptQueued', prompt: cmd.prompt }]);
  }
  if (s.phase.kind === 'starting') {
    if (cmd.noQueue) return acpErr.sessionBusy('The agent is starting');
    // A session cell exists before provider session/new completes. Hold manual prompts in the
    // same runtime queue as every other queued prompt; SessionReady owns the first drain.
    return ok([{ type: 'PromptQueued', prompt: cmd.prompt }]);
  }
  if (!isPromptReady(phaseToLifecycle(s.phase))) {
    return acpErr.invalidState(`Cannot send a prompt while session is '${s.phase.kind}'`);
  }
  return ok([{ type: 'PromptStarted', prompt: cmd.prompt }]);
}

function decideQueueEdit(
  s: SessionMachineState,
  cmd: Extract<Command, { type: 'EditQueuedPrompt' }>,
): Result<DomainEvent[], AcpRuntimeError> {
  const prompt = s.queuedPrompts.find((entry) => entry.id === cmd.id);
  if (prompt?.queueDispatching) return acpErr.invalidState('The queued message is awaiting native admission');
  if (cmd.queueEdit && (s.phase.kind === 'closed' || s.phase.kind === 'lost' || s.phase.kind === 'replaying')) {
    return acpErr.invalidState('The session cannot reserve a queued message for editing');
  }
  if (cmd.queueEdit && s.queuedPrompts.some((entry) => entry.id !== cmd.id && entry.queueEdit)) {
    return acpErr.invalidState('Another queued message is already being edited');
  }
  if (!prompt) return cmd.queueEdit === undefined ? ok([])
    : acpErr.invalidState('The queued message is no longer available for editing');
  // Acquiring/updating an edit never replaces the committed prompt with a stale client echo.
  const input = cmd.queueEdit ? { text: prompt.text, origin: prompt.origin,
    hiddenContext: prompt.hiddenContext, attachments: prompt.attachments, annotations: prompt.annotations, coalesceKey: prompt.coalesceKey } : cmd.input;
  const queueEdit = cmd.queueEdit && !prompt.queueEdit ? { ...cmd.queueEdit, draftText: prompt.text } : cmd.queueEdit;
  return ok([{ type: 'QueuedPromptEdited', id: cmd.id, input, updatedAt: cmd.updatedAt,
    ...(queueEdit !== undefined ? { queueEdit } : {}) }]);
}

function decideQueueReorder(
  s: SessionMachineState,
  cmd: Extract<Command, { type: 'ReorderQueue' }>,
): Result<DomainEvent[], AcpRuntimeError> {
  if (s.queuedPrompts.some((prompt) => prompt.queueDispatching)) {
    return acpErr.invalidState('A queued message is awaiting native admission');
  }
  const knownIds = new Set(s.queuedPrompts.map((prompt) => prompt.id));
  if (cmd.ids.length !== knownIds.size || cmd.ids.some((id) => !knownIds.has(id))) {
    return acpErr.invalidState('Queue reorder ids must match the queued prompts');
  }
  return ok([{ type: 'QueueReordered', ids: cmd.ids }]);
}

function decideQueueReservation(
  s: SessionMachineState,
  cmd: Extract<Command, { type: 'ReserveQueuedPrompt' }>,
): Result<DomainEvent[], AcpRuntimeError> {
  const head = s.queuedPrompts.at(0);
  if (s.phase.kind !== 'working' || head?.id !== cmd.id || head.queueEdit || head.queueDispatching) {
    return acpErr.invalidState('The queue head is not available for steering');
  }
  return ok([{ type: 'QueuedPromptReserved', id: cmd.id }]);
}

function decideQueueRemoval(
  s: SessionMachineState,
  cmd: Extract<Command, { type: 'RemoveQueuedPrompt' }>,
): Result<DomainEvent[], AcpRuntimeError> {
  if (s.queuedPrompts.some((prompt) => prompt.id === cmd.id && prompt.queueDispatching)) {
    return acpErr.invalidState('The queued message is awaiting native admission');
  }
  if (!s.queuedPrompts.some((prompt) => prompt.id === cmd.id)) return ok([]);
  return ok([{ type: 'QueuedPromptRemoved', id: cmd.id }]);
}

function decideMode(
  s: SessionMachineState,
  cmd: Extract<Command, { type: 'SetMode' }>,
  ctx: SessionMachineContext,
): Result<DomainEvent[], AcpRuntimeError> {
  if (!ctx.modeIds?.includes(cmd.modeId)) {
    return acpErr.setModeFailed({
      name: 'Error',
      message: `Mode '${cmd.modeId}' is not in the available modes list`,
    });
  }
  return ok([]);
}

type Evolution = { state: SessionMachineState; effects: Effect[] };

function changed(state: SessionMachineState, patch: Partial<SessionMachineState>, after: Effect[] = []): Evolution {
  return { state: { ...state, ...patch }, effects: [{ type: 'state' }, ...after] };
}

function evolve(s: SessionMachineState, ev: DomainEvent): Evolution {
  switch (ev.type) {
    case 'ReplayStarted':
      if (s.phase.kind !== 'starting') return warn(s, `ReplayStarted in phase '${s.phase.kind}'`);
      return changed(s, { phase: { kind: 'replaying' } });

    case 'ReplayEnded':
      return evolveReplayEnd(s, ev);

    case 'ReplayAbandoned':
      if (s.phase.kind !== 'replaying') return warn(s, `ReplayAbandoned in phase '${s.phase.kind}'`);
      // Wait for the new provider session ID before draining the queue.
      return changed(s, { phase: { kind: 'starting' } });

    case 'SessionReady': {
      if (s.phase.kind !== 'starting') return warn(s, `SessionReady in phase '${s.phase.kind}'`);
      const { queuedPrompts, effects: queueEffects } = dequeuePromptEffects(s);
      return changed(s, { phase: { kind: 'ready' }, queuedPrompts }, queueEffects);
    }

    case 'SessionLoaded':
      if (s.phase.kind !== 'replaying') return warn(s, `SessionLoaded in phase '${s.phase.kind}'`);
      return { state: s, effects: [] };

    case 'PromptStarted':
      if (s.phase.kind !== 'ready') return warn(s, `PromptStarted in phase '${s.phase.kind}'`);
      return { state: s, effects: [{ type: 'promptStarted', prompt: ev.prompt }] };

    case 'PromptRefused':
      return changed(s, { phase: { kind: 'ready' } });

    case 'WorkStarted':
      if (s.phase.kind === 'working' || s.phase.kind === 'cancelling') return { state: s, effects: [] };
      if (s.phase.kind !== 'ready') return warn(s, `WorkStarted in phase '${s.phase.kind}'`);
      // Clear the last outcome so a new failure produces its own edge (#4618).
      return changed(s, { phase: { kind: 'working' }, lastTurnOutcome: 'none' }, [{ type: 'agentEvent', phase: 'start' }]);

    case 'PromptSteered':
      // 插进 agent 正在干的活:状态不变;实际发送由 sendPromptInternal 认这个 effect 标记后同步接手。
      return { state: s, effects: [{ type: 'promptSteered', prompt: ev.prompt }] };

    default:
      return evolveQueueOrActivity(s, ev);
  }
}

function evolveQueueOrActivity(
  s: SessionMachineState,
  ev: Extract<DomainEvent, { type:
    | 'PromptQueued' | 'QueuedPromptReserved' | 'QueuedPromptReleased'
    | 'QueuedPromptEdited' | 'QueuedPromptRemoved' | 'QueueReordered'
    | 'WorkEnded' | 'AgentsChanged' | 'BackgroundCommandsChanged' | 'CancellationRequested'
    | 'PermissionRequested' | 'PermissionResolved' | 'AdmissionReady' | 'ProcessClosed'
  }>,
): Evolution {
  switch (ev.type) {
    // Queueing from idle must leave the item editable and reorderable. #4660 is handled by
    // keeping failed prompts out of the queue; the product admission path sends directly when idle (#6762).
    case 'PromptQueued':
      return evolveQueuedPrompt(s, ev);

    case 'QueuedPromptReserved':
      return changed(s, { queuedPrompts: s.queuedPrompts.map(prompt => prompt.id === ev.id
        ? { ...prompt, queueDispatching: true } : prompt) });

    case 'QueuedPromptReleased':
      return changed(s, { queuedPrompts: ev.accepted
        ? s.queuedPrompts.filter(prompt => prompt.id !== ev.id)
        : s.queuedPrompts.map(prompt => {
          if (prompt.id !== ev.id) return prompt;
          const { queueDispatching: _reserved, ...input } = prompt;
          return input;
        }) });

    case 'QueuedPromptEdited':
      return changed(s, { queuedPrompts: s.queuedPrompts.map(prompt => prompt.id === ev.id ? applyQueueEdit(prompt, ev) : prompt) });

    case 'QueuedPromptRemoved':
      return changed(s, { queuedPrompts: s.queuedPrompts.filter(prompt => prompt.id !== ev.id) });

    case 'QueueReordered': {
      const byId = new Map(s.queuedPrompts.map((prompt) => [prompt.id, prompt]));
      const queuedPrompts = ev.ids.flatMap(id => byId.get(id) ?? []);
      return changed(s, { queuedPrompts });
    }

    default:
      return evolveActivity(s, ev);
  }
}

function evolveActivity(
  s: SessionMachineState,
  ev: Extract<DomainEvent, { type:
    | 'WorkEnded' | 'AgentsChanged' | 'BackgroundCommandsChanged' | 'CancellationRequested'
    | 'PermissionRequested' | 'PermissionResolved' | 'AdmissionReady' | 'ProcessClosed'
  }>,
): Evolution {
  switch (ev.type) {
    case 'WorkEnded':
      return evolveWorkEnded(s, ev);

    case 'AgentsChanged': {
      const { queuedPrompts, effects: queueEffects } =
        dequeuePromptEffects(s, ev.runningCount === 0 && s.phase.kind === 'ready' && ev.dequeueQueuedPrompt !== false);
      return changed(s, { backgroundAgentCount: ev.runningCount, queuedPrompts }, queueEffects);
    }

    case 'BackgroundCommandsChanged':
      return changed(s, { backgroundCommandTaskIds: ev.taskIds });

    case 'CancellationRequested':
      return evolveCancellation(s);

    case 'PermissionRequested':
      return {
        state: { ...s, pendingPermissions: [...s.pendingPermissions, ev.request] },
        effects: [{ type: 'permissionRequest', request: ev.request }],
      };

    case 'PermissionResolved':
      return {
        state: {
          ...s,
          pendingPermissions: s.pendingPermissions.filter((p) => p.requestId !== ev.requestId),
        },
        effects: [{ type: 'permissionResolved', requestId: ev.requestId, cancelled: false }],
      };

    case 'AdmissionReady': {
      if (s.phase.kind !== 'ready') return warn(s, `AdmissionReady in phase '${s.phase.kind}'`);
      const { queuedPrompts, effects: queueEffects } = dequeuePromptEffects(s);
      return changed(s, { queuedPrompts }, queueEffects);
    }

    case 'ProcessClosed': {
      const failure = ev.abnormal === false ? null : adapterExitFailure(ev.exit, s, ev.promptInFlight === true);
      const drainEffects: Effect[] = s.pendingPermissions.map((p) => ({
        type: 'permissionResolved' as const,
        requestId: p.requestId,
        cancelled: true,
      }));
      return {
        state: {
          ...s,
          phase: failure ? { kind: 'lost', failure } : { kind: 'closed', exitCode: ev.exit.exitCode },
          failure,
          pendingPermissions: [],
        },
        effects: [
          ...drainEffects,
          { type: 'settleAgents', scope: 'all', status: 'failed' },
          { type: 'state' },
          { type: 'closed', exitCode: ev.exit.exitCode },
        ],
      };
    }
  }
}

function evolveReplayEnd(s: SessionMachineState, ev: Extract<DomainEvent, { type: 'ReplayEnded' }>): Evolution {
  if (s.phase.kind !== 'replaying') return warn(s, `ReplayEnded in phase '${s.phase.kind}'`);
  const { queuedPrompts, effects: queueEffects } = dequeuePromptEffects(s);
  const effects: Effect[] = ev.status === 'error' ? [{ type: 'agentEvent', phase: 'error' }] : [];
  effects.push({ type: 'settleAgents', scope: 'turn', status: 'completed' }, ...queueEffects);
  return changed(s, { phase: { kind: 'ready' }, queuedPrompts,
    ...(ev.status === 'error' ? { lastTurnOutcome: 'errored' } : {}) }, effects);
}

function evolveQueuedPrompt(s: SessionMachineState, { prompt, retainIdentity }: Extract<DomainEvent, { type: 'PromptQueued' }>): Evolution {
  if (!prompt.origin) throw new Error(`Queued prompt ${prompt.id} has no explicit origin`);
  // Explicit queue operations leave admission to the caller so waiting entries stay editable (#6762).
  const queue = s.queuedPrompts;
  // The promptRequired/preparation race can send an already-admitted input back to the waiting queue.
  if (retainIdentity) {
    if (queue.some(entry => entry.id === prompt.id)) return changed(s, {
      queuedPrompts: queue.map(entry => entry.id === prompt.id ? { ...entry, coalesceKey: undefined } : entry),
    });
    // Previously admitted input goes ahead of newer entries with its key and cannot be coalesced again.
    const { coalesceKey, ...retained } = prompt;
    const index = coalesceKey === undefined ? -1 : queue.findIndex(entry => entry.coalesceKey === coalesceKey && !entry.queueDispatching);
    const queuedPrompts = [...queue];
    queuedPrompts.splice(index < 0 ? queuedPrompts.length : index, 0, retained);
    return changed(s, { queuedPrompts });
  }
  if (queue.some(entry => entry.id === prompt.id && entry.queueDispatching)) return { state: s, effects: [] };
  const key = prompt.coalesceKey;
  const index = key === undefined ? -1 : queue.findIndex(entry =>
    entry.coalesceKey === key && !entry.queueEdit && !entry.queueDispatching);
  if (index < 0) return changed(s, { queuedPrompts: [...queue, prompt] });
  // Same-key replacement keeps the older entry's position, identity and creation time (#6387).
  const { id, createdAt } = queue[index];
  const queuedPrompts = queue.map((entry, at) => at === index ? { ...prompt, id, createdAt } : entry);
  return changed(s, { queuedPrompts });
}

function evolveWorkEnded(s: SessionMachineState, ev: Extract<DomainEvent, { type: 'WorkEnded' }>): Evolution {
  // #4618 ACP stop reasons have no failure variant. Record failure separately so null never means the turn did not start.
  const stopReason = ev.outcome.kind === 'stopped' ? ev.outcome.stopReason : null;
  const errored = ev.outcome.kind === 'errored';
  const lastTurnOutcome = errored ? 'errored' : 'stopped';
  // Record an end before provider admission without stopping or draining anything.
  if (s.phase.kind === 'ready') return changed(s, { lastStopReason: stopReason, lastTurnOutcome });
  if (s.phase.kind !== 'working' && s.phase.kind !== 'cancelling') return warn(s, `WorkEnded in phase '${s.phase.kind}'`);
  // Ending foreground work releases the next input. Background agents do not keep the foreground turn open.
  const { queuedPrompts, effects: queueEffects } = dequeuePromptEffects(s, ev.dequeueQueuedPrompt);
  const effects: Effect[] = [
    { type: 'agentEvent', phase: errored ? 'error' : 'stop' },
    { type: 'settleAgents', scope: 'turn', status: 'completed' },
  ];
  if (errored || stopReason === 'cancelled') effects.push({ type: 'settleAgents', scope: 'all', status: 'failed' });
  return changed(s, { phase: { kind: 'ready' }, lastStopReason: stopReason, lastTurnOutcome, queuedPrompts },
    effects.concat(queueEffects));
}

function evolveCancellation(s: SessionMachineState): Evolution {
  const working = s.phase.kind === 'working';
  if (!working && s.backgroundAgentCount === 0) return warn(s, `CancellationRequested in phase '${s.phase.kind}'`);
  const effects: Effect[] = s.pendingPermissions.map(p => ({
    type: 'permissionResolved', requestId: p.requestId, cancelled: true,
  }));
  if (!working) effects.push({ type: 'settleAgents', scope: 'all', status: 'failed' });
  effects.push({ type: 'state' });
  return { state: { ...s, phase: working ? { kind: 'cancelling' } : s.phase, pendingPermissions: [] }, effects };
}

function warn(
  s: SessionMachineState,
  message: string
): { state: SessionMachineState; effects: Effect[] } {
  return { state: s, effects: [{ type: 'warn', message }] };
}

function applyQueueEdit(prompt: QueuedPrompt, event: Extract<DomainEvent, { type: 'QueuedPromptEdited' }>): QueuedPrompt {
  const { queueEdit: previous, ...rest } = prompt;
  const queueEdit = event.queueEdit === undefined ? previous : event.queueEdit;
  return { ...rest, ...event.input, updatedAt: event.updatedAt, ...(queueEdit ? { queueEdit } : {}) };
}


/**
 * @@@按来源抽干 - manual 是一条一轮；其它来源保留自己的批次语义。
 *
 * manual 只取队首一条。其它来源取队首那段**同类的连续条目**一次发出:
 * 三条 typed ⇒ provider 收一条;回合里攒下的三条投递信封 ⇒ 也只收一条
 * (#4652,owner:几十个 agent 辩论时队列要一次抽干)。
 *
 * ⚠️ machine 只决定**哪些条目一起出队**(队列策略),❌ 不决定它们的字节怎么拼 ——
 * 那是 cell 的事,因为信封合并的唯一属主 `mergeDeliveryEnvelopes` 住在 core,
 * 由宿主经 cell-deps 注入。在这里复制信封语义 = #4429 删掉的第二属主。
 */

function dequeuePromptEffects({ queuedPrompts, queueHeld }: SessionMachineState, dequeue = true): {
  queuedPrompts: readonly QueuedPrompt[];
  effects: Effect[];
} {
  const head = queuedPrompts.at(0);
  const ready = (row: QueuedPrompt) => !row.queueEdit && !row.queueDispatching && row.queueTiming !== 'held';
  if (!dequeue || queueHeld || !head || !ready(head)) return { queuedPrompts, effects: [] };
  const kind = mergeKind(head);
  let end = 1;
  if (kind !== 'alone') {
    while (end < queuedPrompts.length && ready(queuedPrompts[end])
      && mergeKind(queuedPrompts[end]) === kind) end += 1;
  }
  const sources = queuedPrompts.slice(0, end);
  return {
    queuedPrompts: queuedPrompts.slice(end),
    effects: [{ type: 'sendPrompt', sources }],
  };
}

/**
 * 一个条目能和谁并作一轮。**两个排除项的理由互不相干,所以分开写、分开判** ——
 * 它们曾经挤在同一个判别式里,结果 owner 只要求反转其中一条时,另一条差点被顺手一起反掉(#4652)。
 *
 * - `'alone'`(manual 或带附件):manual 按用户输入顺序一条一轮；附件的图片在 provider 请求里
 *   排在正文之前,几条各带一张图拼起来 ⇒ 图全堆在
 *   合并正文前面,**图↔文对不上号**。这条与"辩论消息该不该合"正交;要折叠附件得先解决图文归属,
 *   那是另一个问题。⇒ 单走一轮。
 * - `'typed'` / `'envelope'`:两类都合并,但**不互相混**。typed 是这个会话里原样发出、不带投递信封
 *   的正文;envelope 带 per-message 归因(from/chat/msg)。把两者拼进同一条会让人说的话和投递事实
 *   分不开,所以只在同类之间连成一段。
 */
type MergeKind = 'alone' | 'typed' | 'envelope';

function mergeKind(prompt: QueuedPrompt): MergeKind {
  if (prompt.origin === 'manual' || prompt.attachments?.length || prompt.annotations?.length) return 'alone';
  return prompt.origin === 'typed' ? 'typed' : 'envelope';
}

export function queuedPromptMergeKind(prompt: QueuedPrompt): MergeKind {
  return mergeKind(prompt);
}

/**
 * typed 那类的拼法:正文之间只放一个空行,自己不添一个字 —— 按 spec delivery-routing
 * 「缺席信封就是当面标记」。信封那类**不走这里**,走宿主注入的唯一属主。
 */
export function mergeTypedPrompts(sources: readonly QueuedPrompt[]): QueuedPrompt {
  const [head] = sources;
  if (sources.length === 1) return head;
  const join = (parts: readonly (string | undefined)[]): string =>
    parts.filter((part): part is string => !!part?.trim()).join('\n\n');
  return {
    id: head.id,
    origin: 'typed',
    text: join(sources.map((prompt) => prompt.text)),
    createdAt: head.createdAt,
    updatedAt: Math.max(...sources.map((prompt) => prompt.updatedAt)),
  };
}

/** agent 在不在干活。后台子代理不算(park)。 */
function isBusy(s: SessionMachineState): boolean {
  return s.phase.kind === 'working' || s.phase.kind === 'cancelling';
}

export function isPromptReady(lifecycle: SessionLifecycle): boolean {
  return lifecycle === 'ready';
}

function projectSessionState(
  s: SessionMachineState,
  activeTurnId: string | null,
): SessionState {
  const lifecycle = phaseToLifecycle(s.phase);
  const isGenerating = isBusy(s) || s.backgroundAgentCount > 0;
  return {
    lifecycle,
    activeTurnId,
    pendingPermissions: structuredClone([...s.pendingPermissions]),
    lastStopReason: s.lastStopReason,
    lastTurnOutcome: s.lastTurnOutcome,
    queuedPrompts: structuredClone([...s.queuedPrompts]),
    backgroundAgentCount: s.backgroundAgentCount,
    backgroundCommandCount: s.backgroundCommandTaskIds.length,
    backgroundCommandTaskIds: [...s.backgroundCommandTaskIds],
    isGenerating,
    canSubmit: isPromptReady(lifecycle),
    canCancel: s.phase.kind === 'working' || s.backgroundAgentCount > 0,
    failure: s.failure,
  };
}

export class SessionMachine {
  private _state: SessionMachineState;

  constructor(sessionId: string, private readonly holdsQueue: () => boolean = () => false) {
    this._state = initialMachineState(sessionId);
  }

  get phase(): SessionPhase {
    return this._state.phase;
  }
  get lifecycle(): SessionLifecycle {
    return phaseToLifecycle(this._state.phase);
  }
  get pendingPermissions(): readonly AcpPermissionRequest[] {
    return this._state.pendingPermissions;
  }
  get lastStopReason(): StopReason | null {
    return this._state.lastStopReason;
  }
  get queuedPrompts(): readonly QueuedPrompt[] {
    return this._state.queuedPrompts;
  }
  get backgroundAgentCount(): number {
    return this._state.backgroundAgentCount;
  }
  get isWorking(): boolean {
    return this._state.phase.kind === 'working' || this._state.phase.kind === 'cancelling';
  }
  get canSubmit(): boolean {
    return isPromptReady(this.lifecycle);
  }
  get canCancel(): boolean {
    return this._state.phase.kind === 'working' || this._state.backgroundAgentCount > 0;
  }
  get isGenerating(): boolean {
    return this.isWorking || this._state.backgroundAgentCount > 0;
  }

  dispatch(
    cmd: Command,
    ctx: SessionMachineContext = emptySessionMachineContext()
  ): Result<Effect[], AcpRuntimeError> {
    const decision = decide(this._state, cmd, ctx);
    if (!decision.success) return decision;
    const allEffects: Effect[] = [];
    for (const event of decision.data) {
      const { state, effects } = evolve(this._state, event);
      this._state = state;
      allEffects.push(...effects);
    }
    return ok(allEffects);
  }

  apply(...events: DomainEvent[]): Effect[] {
    const allEffects: Effect[] = [];
    for (const event of events) {
      const { state, effects } = evolve({ ...this._state, queueHeld: this.holdsQueue() }, event);
      this._state = state;
      allEffects.push(...effects);
    }
    return allEffects;
  }

  /** `activeTurnId` 是转录里正开着的那一组(展示用的分组,由 cell 给),❌ 不是状态机的东西。 */
  sessionState(activeTurnId: string | null): SessionState {
    return projectSessionState(this._state, activeTurnId);
  }
}
// The state machine for the ACP Session
