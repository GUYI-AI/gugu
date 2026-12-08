/**
 * 乐观行:已经发出、真的那一轮还没开出来的那一句。
 *
 * 转录(ChatRoot)与对话左缘的时间线都把它当成一轮来画,所以「它长什么样」只在这里定一次 ——
 * 两处各拼一份,交接给真的那一轮时总有一处对不上(位置跳、刻度晚到)。
 */
import type { ChatAttachment, ChatItem, InputSendStatus, TranscriptMessage, TranscriptTurn, TurnProcessItem } from '@session-chat/model';
import type { ToolNode } from '@gugu/session-core/acp/client';
import { nativeMessageKey } from '@gugu/session-core/session-record/native-read';
import { deliverySourceIds as sourceMessageIds } from '@gugu/core/local/agent/deliveryIdentity';

export type PendingPrompt = {
  id: string;
  text: string;
  attachments?: ChatAttachment[];
  /** The comments sent with it, drawn as its turn will draw them. */
  annotations?: readonly import('@gugu/session-core/acp/client').TurnAnnotation[];
  /**
   * 发出的时刻:这一轮唯一的计时起点。真的那一轮开出时带着同一个时刻(`PromptInput.sentAt`),交接时计时不回跳、
   * 那句话也不跳(同一天)。
   */
  sentAt?: number;
  /** A host queue row: new history (a seed while the session attaches) does not take it, only its own turn does. */
  held?: boolean;
  /** Its session is still starting (the lifecycle's own state): the live line says so instead of the working label. */
  starting?: TurnProcessItem['starting'];
  /** Ordinary sender custody, kept here until this exact input is visible in the transcript. */
  delivery?: InputSendStatus;
  /** Existing user identities cannot acknowledge this input when older history is loaded. */
  baselineMessageIds?: readonly string[];
  afterTurnId?: string;
  /** Native position visible when this incoming message first appeared; streaming cannot move it. */
  position?: { turnId?: string; afterItemId?: string; withinTurn?: boolean; turnStartedAt?: number; referenceId?: string };
  /** Host-owned incoming delivery, with its original envelope and sender. */
  received?: boolean;
  hostSequence?: number;
  /** A definitive sender-side refusal is rebuilt from the outbox, never retained as a host receipt. */
  senderRejected?: boolean;
  /** The person's stop holds it on the host: nothing runs for it until the stop lets go (no process row). */
  stopped?: boolean;
  /** Once found, a receipt stays on this native message even if a later history window omits it. */
  nativeEcho?: { turnId: string; itemId: string };
};

type NativeDelivery = { item: TranscriptMessage; sourceIds: ReadonlySet<string> };
export type PendingMessageProjectionCache = WeakMap<TranscriptTurn, { inputs: readonly (PendingPrompt | undefined)[]; turn: TranscriptTurn; native?: readonly NativeDelivery[] }>;
const projectionEchoes = new WeakMap<PendingMessageProjectionCache, Map<string, NonNullable<PendingPrompt['nativeEcho']>>>();

export function pendingInputPosition(turn: TranscriptTurn | undefined): NonNullable<PendingPrompt['position']> {
  const last = (items: readonly ChatItem[]): ChatItem | undefined => {
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i]!;
      const leaf = item.kind === 'tool-group' ? last(item.children) : item;
      if (leaf) return leaf;
    }
  };
  return { turnId: turn?.id, afterItemId: turn ? last(turn.items)?.id : undefined, withinTurn: !!turn && !turn.outcome, turnStartedAt: turn?.startedAt, referenceId: turn?.referenceId };
}

/** Storage changes display ids, not the immutable live origin or the item suffixes. */
function positionInTurn(position: PendingPrompt['position'], turn: TranscriptTurn): PendingPrompt['position'] {
  if (!position || position.turnId === turn.id) return position;
  if (!position.turnId) return undefined;
  const original = position.turnId;
  const anchor = position.afterItemId;
  const mapped = anchor?.startsWith(original + ':') ? turn.id + anchor.slice(original.length) : anchor;
  const mappedPosition = { ...position, turnId: turn.id, afterItemId: mapped };
  if (position.referenceId) return turn.referenceId === position.referenceId ? mappedPosition : undefined;
  // Older/replayed turns lack referenceId. Require the same session, original clock and existing
  // rewritten anchor; the caller rejects ambiguous matches rather than guessing a store sequence.
  const marker = original.lastIndexOf(':turn:');
  const session = marker < 0 ? undefined : original.slice(0, marker + 6);
  const has = (items: readonly ChatItem[]): boolean => items.some(item => item.id === mapped || (item.kind === 'tool-group' && has(item.children)));
  if (session && turn.id.startsWith(session) && /^s\d+$/.test(turn.id.slice(session.length))
    && position.turnStartedAt !== undefined && position.turnStartedAt === turn.startedAt && (!mapped || has(turn.items))) return mappedPosition;
}

/** A growing tool group can straddle the boundary; retain both groups and every native child id. */
function splitTools(items: readonly ToolNode[], anchor: string, suffix: string): { before: ToolNode[]; after: ToolNode[] } | undefined {
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if (item.id === anchor) return { before: items.slice(0, i + 1), after: items.slice(i + 1) };
    if (item.kind !== 'tool-group') continue;
    const split = splitTools(item.children, anchor, suffix);
    if (!split) continue;
    const after = items.slice(i + 1);
    if (split.after.length) after.unshift({ ...item, id: `${item.id}@${suffix}`, children: split.after });
    return { before: [...items.slice(0, i), { ...item, children: split.before }], after };
  }
}

function hasPromptId(item: TranscriptMessage, id: string): boolean {
  return item._meta?.guguClientMessageId === id || item.id === id || (id.length >= 16 && item.id.includes(id));
}

const normalizedPromptText = (text: string) => text.replace(/\s+/g, ' ').trim();

/** A new history seed or an unrelated active turn is not a receipt for this input. */
function findPendingPromptEcho(prompt: PendingPrompt, turns: readonly TranscriptTurn[]): PendingPrompt['nativeEcho'] {
  const deliveryIds = prompt.received ? sourceMessageIds(prompt.text) : [];
  const promptText = normalizedPromptText(prompt.text);
  const baseline = new Set(prompt.baselineMessageIds?.map(nativeMessageKey));
  const before = turns.findIndex(turn => turn.id === prompt.afterTurnId);
  // Persisting a runtime turn renumbers its display prefix. Its native user identity remains the same anchor.
  const anchor = before >= 0 || prompt.afterTurnId === undefined ? before : turns.findLastIndex(turn =>
    turn.items.some(item => item.kind === 'message' && item.role === 'user' && baseline.has(nativeMessageKey(item.id))));
  const matches = (item: TranscriptTurn['items'][number], index: number) => {
    if (item.kind !== 'message' || item.role !== 'user') return false;
    if (prompt.nativeEcho) return nativeMessageKey(item.id) === nativeMessageKey(prompt.nativeEcho.itemId);
    if (hasPromptId(item, prompt.id)) return true;
    if (deliveryIds.length) {
      const nativeIds = new Set(sourceMessageIds(item.text));
      if (deliveryIds.every(id => nativeIds.has(id))) return true;
    }
    if (baseline.has(nativeMessageKey(item.id)) || normalizedPromptText(item.text) !== promptText) return false;
    // Sender and host clocks are independent. An empty baseline anchors a first input before the first turn.
    return prompt.afterTurnId === undefined ? baseline.size === 0 : anchor >= 0 && index > anchor;
  };
  for (let index = turns.length - 1; index >= 0; index--) {
    const turn = turns[index];
    const item = turn.items.findLast(item => matches(item, index));
    if (item) return { turnId: turn.id, itemId: item.id };
  }
}

/**
 * What a person sees of an input's delivery: only whether they must act now (owner: sending, delivered, failed).
 * Failed or unknown needs them (resend in place); delivered draws nothing; every other state is still being sent, on
 * its own. The bubble draws that as a ring, except `receiving` (the host has it, the agent has not taken it in): three
 * dots (`InputSendStatus`).
 */
export function inputSendLook(status: InputSendStatus | undefined): 'sending' | 'delivered' | 'failed' | null {
  if (!status) return null;
  if (status.state === 'failed' || status.state === 'unknown') return 'failed';
  return status.state === 'accepted' ? 'delivered' : 'sending';
}

/** The host settled this input as failed or unknown: it did not reach the agent, so no run of the agent contains it. */
export function endedDelivery(input: PendingPrompt): boolean {
  return input.delivery?.state === 'failed' || input.delivery?.state === 'unknown';
}

/** The host settled this input as taken by the agent: it waits for nothing, its native echo found or not. */
function takenDelivery(input: PendingPrompt): boolean {
  return input.delivery?.state === 'accepted';
}

/**
 * Settled either way, it waits for nothing: drawn where it already stands (`drawnInPlace`), else at its send time
 * (`atSendTime`), ❌ never in the waiting tail.
 */
function settledDelivery(input: PendingPrompt): boolean {
  return endedDelivery(input) || takenDelivery(input);
}

export function pendingPromptLanded(prompt: PendingPrompt, turns: readonly TranscriptTurn[]): boolean {
  return findPendingPromptEcho(prompt, turns) !== undefined;
}

export function pendingPromptNativeEcho(prompt: PendingPrompt, turns: readonly TranscriptTurn[]): PendingPrompt['nativeEcho'] {
  return prompt.nativeEcho ?? findPendingPromptEcho(prompt, turns);
}

/** History can carry the input's own message (by its id, never its words) before its live turn attaches. */
function pendingPromptInHistory(prompt: PendingPrompt, committed: readonly TranscriptTurn[]): boolean {
  return committed.some(turn => turn.items.some(item => item.kind === 'message' && item.role === 'user'
    && (item.id === prompt.id || item._meta?.guguClientMessageId === prompt.id)));
}

/** Keep the input visible when a native turn starts before its user-message echo arrives. */
function activeTurnWithPending(turn: TranscriptTurn | null, prompt: PendingPrompt | null, committed: readonly TranscriptTurn[] = []): TranscriptTurn | null {
  if (!prompt) return turn;
  // History already draws the input: keep only its running header until the live turn takes over, or it is drawn twice.
  if (!turn) {
    const pending = pendingPromptTurn(prompt);
    if (pendingPromptInHistory(prompt, committed)) pending.items = [];
    return pending;
  }
  if (!prompt.delivery || pendingPromptLanded(prompt, [...committed, turn])) return turn;
  const { items } = pendingPromptTurn(prompt);
  return { ...turn, items: turn.items.some(item => item.kind === 'message' && item.role === 'user')
    ? [...turn.items, ...items] : [...items, ...turn.items] };
}

/** Empty previous process headers must collapse when the pending row first becomes visible, not at native echo. */
export function latestVisibleTurnId(active: TranscriptTurn | null, committed: readonly TranscriptTurn[],
  prompt: PendingPrompt | null, incoming: readonly PendingPrompt[] = []): string | undefined {
  if (active) return active.id;
  const pending = prompt ?? incoming.find(input => !settledDelivery(input) && !pendingPromptLanded(input, committed));
  return pending ? `pending:${pending.id}:turn` : committed.at(-1)?.id;
}

/** Incoming deliveries occupy their native position after the current turn's already visible items. */
export function activeTurnWithInputs(turn: TranscriptTurn | null, prompt: PendingPrompt | null, incoming: readonly PendingPrompt[], committed: readonly TranscriptTurn[] = []): TranscriptTurn | null {
  const waiting = incoming.filter(input => !pendingPromptLanded(input, turn ? [turn] : []));
  const active = activeTurnWithPending(turn, prompt, committed);
  if (!waiting.length) return active;
  if (!active) return { ...pendingPromptTurn(waiting[0]), items: waiting.flatMap(input => pendingPromptTurn(input).items) };
  const items = [...active.items];
  const inserted = new Map<string, string>();
  waiting.forEach(input => {
    const { position } = input;
    const boundary = position && `${position.turnId ?? ''}\0${position.afterItemId ?? ''}`;
    const { items: promptItems } = pendingPromptTurn(input);
    if (boundary === undefined) { items.push(...promptItems); return; }
    const mapped = positionInTurn(position, active);
    const anchor = inserted.get(boundary) ?? mapped?.afterItemId;
    inserted.set(boundary, input.id);
    const offset = mapped ? (anchor ? items.findIndex(item => item.id === anchor) + 1 : 0) : items.length;
    if (anchor && offset === 0) {
      for (const [index, group] of items.entries()) {
        if (group.kind !== 'tool-group') continue;
        const split = splitTools(group.children, anchor, input.id);
        if (!split) continue;
        items.splice(index, 1, { ...group, children: split.before }, ...promptItems,
          ...(split.after.length ? [{ ...group, id: `${group.id}@${input.id}`, children: split.after }] : []));
        return;
      }
    }
    items.splice(offset, 0, ...promptItems);
  });
  return { ...active, items };
}

/** A native echo can exist while its receipt is unknown. Decorate it once instead of adding a second bubble. */
export function projectPendingMessages(committed: readonly TranscriptTurn[], active: TranscriptTurn | null, incoming: readonly PendingPrompt[], cache?: PendingMessageProjectionCache): {
  committed: readonly TranscriptTurn[]; active: TranscriptTurn | null; waiting: readonly PendingPrompt[];
} {
  if (!incoming.length) return { committed, active, waiting: incoming };
  const all = active ? [...committed, active] : committed;
  /** The cache's remembered echoes, created on first use and pruned to the inputs still incoming. */
  let remembered = cache && projectionEchoes.get(cache);
  if (cache && !remembered) projectionEchoes.set(cache, remembered = new Map());
  remembered?.forEach((_, id, echoes) => { if (!incoming.some(input => input.id === id)) echoes.delete(id); });

  // Committed native messages are immutable. Do not reparse their full envelopes for every streaming token.
  const native = all.map(turn => {
    const previous = turn === active ? undefined : cache?.get(turn);
    const messages = previous?.native ?? turn.items.flatMap(item => item.kind === 'message' && item.role === 'user'
      ? [{ item, sourceIds: new Set(sourceMessageIds(item.text)) }] : []);
    if (turn !== active && !previous?.native) cache?.set(turn, { inputs: [], turn, ...previous, native: messages });
    return { turn, messages };
  });
  const bindings = new Map<string, PendingPrompt>();
  const waiting: PendingPrompt[] = [];
  for (const input of incoming) {
    const ids = input.received ? sourceMessageIds(input.text) : [];
    const known = input.nativeEcho ?? remembered?.get(input.id) ?? (ids.length ? undefined : findPendingPromptEcho(input, all));
    const locate = (): PendingPrompt['nativeEcho'] => {
      for (let i = native.length - 1; i >= 0; i--) {
        const { turn, messages } = native[i];
        const match = messages.findLast(({ item, sourceIds }) => known
          ? nativeMessageKey(item.id) === nativeMessageKey(known.itemId)
          : hasPromptId(item, input.id) || (ids.length > 0 && ids.every(id => sourceIds.has(id))));
        if (match) return { turnId: turn.id, itemId: match.item.id };
      }
    };
    const match = locate();
    if (match) { bindings.set(`${match.turnId}\0${match.itemId}`, input); remembered?.set(input.id, match); }
    else if (!known) waiting.push(input);
  }
  // A turn can finish before the provider echoes its injected message. Keep the same boundary
  // when it moves into the committed tier, rather than returning all its tools to the old head.
  const inserted = new Map<TranscriptTurn, PendingPrompt[]>();
  const remaining = waiting.filter(input => {
    const matches = input.position?.withinTurn && !endedDelivery(input) ? committed.filter(turn => positionInTurn(input.position, turn)) : [];
    const target = matches.find(turn => turn.id === input.position?.turnId) ?? (matches.length === 1 ? matches[0] : undefined);
    if (target) inserted.set(target, [...(inserted.get(target) ?? []), input]);
    return !target;
  });
  // A taken delivery keeps the place it is drawn at in the running turn, so its echo takes over there.
  const drawnInPlace = (input: PendingPrompt) => takenDelivery(input) && !!active
    && (input.position === undefined || !!positionInTurn(input.position, active));
  const settled = remaining.filter(input => settledDelivery(input) && !drawnInPlace(input));
  if (!(bindings.size + inserted.size + settled.length)) return { committed, active, waiting };
  return {
    committed: atSendTime(committed.map(decorate), settled),
    active: active ? decorate(active) : null,
    waiting: remaining.filter(input => !settled.includes(input)),
  };

  function decorate(turn: TranscriptTurn): TranscriptTurn {
    const added = inserted.get(turn) ?? [];
    const inputs = [...turn.items.map(item => bindings.get(`${turn.id}\0${item.id}`)), ...added];
    const previous = turn === active ? undefined : cache?.get(turn);
    if (previous && previous.inputs.length === inputs.length && previous.inputs.every((input, index) => input === inputs[index])) return previous.turn;
    // A native user input is positive delivery evidence, even when its turn ended in an error.
    const items = turn.items.map((item, index) => {
      const delivery = inputs[index]?.delivery;
      return delivery && delivery.state !== 'unknown' ? { ...item, sendStatus: delivery } : item;
    });
    const decorated = items.some((item, index) => item !== turn.items[index]) ? { ...turn, items } : turn;
    const result = added.length ? activeTurnWithInputs(decorated, null, added)! : decorated;
    if (turn !== active) cache?.set(turn, { inputs, turn: result, native: previous?.native });
    return result;
  }
}

const settledTurns = new WeakMap<PendingPrompt, TranscriptTurn>();

/**
 * A delivery the host settled (failed, unknown, or taken by the agent with no native echo to stand in for it) waits for
 * nothing: it is a message of its own at the time it was sent, among the committed turns. ❌ After them: an old one would
 * sit under today's history with its old date.
 */
function atSendTime(turns: TranscriptTurn[], settled: readonly PendingPrompt[]): TranscriptTurn[] {
  for (const input of settled) {
    let turn = settledTurns.get(input);
    if (!turn) settledTurns.set(input, turn = pendingPromptTurn(input));
    const at = input.sentAt;
    const index = at === undefined ? -1 : turns.findIndex(other => other.startedAt !== undefined && other.startedAt > at);
    turns.splice(index < 0 ? turns.length : index, 0, turn);
  }
  return turns;
}

/** 乐观行画成的那一轮:只有人说的那一句。 */
export function pendingPromptTurn(prompt: PendingPrompt): TranscriptTurn {
  return {
    id: `pending:${prompt.id}:turn`,
    seq: 0,
    initiator: prompt.received ? 'agent' : 'user',
    ...(prompt.sentAt !== undefined ? { startedAt: prompt.sentAt } : {}),
    items: [{
      kind: 'message',
      id: prompt.id,
      seq: 0,
      ...(prompt.sentAt !== undefined ? { at: prompt.sentAt } : {}),
      role: 'user',
      text: prompt.text,
      // The optimistic row says so (@@@rv-marker): a record's copy can carry the same client id as its own id.
      _meta: { guguClientMessageId: prompt.id, guguOptimistic: true },
      attachments: prompt.attachments,
      ...(prompt.annotations?.length ? { annotations: [...prompt.annotations] } : {}),
      ...(prompt.delivery ? { sendStatus: prompt.delivery } : {}),
    } as TranscriptTurn['items'][number]],
  };
}
