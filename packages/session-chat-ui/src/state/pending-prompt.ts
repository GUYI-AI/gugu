/**
 * 乐观行:已经发出、真的那一轮还没开出来的那一句。
 *
 * 转录(ChatRoot)与对话左缘的时间线都把它当成一轮来画,所以「它长什么样」只在这里定一次 ——
 * 两处各拼一份,交接给真的那一轮时总有一处对不上(位置跳、刻度晚到)。
 */
import type { ChatAttachment, InputSendStatus, TranscriptMessage, TranscriptTurn, TurnProcessItem } from '@session-chat/model';
import { nativeMessageKey } from '@gugu/session-core/session-record/native-read';
import { deliverySourceIds as sourceMessageIds, matchesDeliveryIdentity } from '@gugu/core/local/agent/deliveryIdentity';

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
  /** Host-owned incoming delivery, with its original envelope and sender. */
  received?: boolean;
  hostSequence?: number;
  /** The sender's own copy (a refusal, or an input its host does not hold yet): rebuilt from the outbox, never retained as a host receipt. */
  fromSender?: boolean;
  /** The person's stop holds it on the host: nothing runs for it until the stop lets go (no process row). */
  stopped?: boolean;
};

type NativeDelivery = { item: TranscriptMessage; sourceIds: ReadonlySet<string> };
export type PendingMessageProjectionCache = WeakMap<TranscriptTurn, { inputs: readonly (PendingPrompt | undefined)[]; turn: TranscriptTurn; native?: readonly NativeDelivery[] }>;
const landedInputs = new WeakMap<PendingMessageProjectionCache, Set<string>>();

/**
 * The inputs whose message a transcript already showed, kept to those still incoming. Once its message was there, a
 * later history window without it does not bring the input back as a row of its own.
 */
function landedIn(cache: PendingMessageProjectionCache | undefined, incoming: readonly PendingPrompt[]): Set<string> {
  if (!cache) return new Set();
  const landed = landedInputs.get(cache) ?? new Set<string>();
  landedInputs.set(cache, landed);
  for (const id of landed) if (!incoming.some(input => input.id === id)) landed.delete(id);
  return landed;
}
/** Whether `item` is the input by its ids: the one rule the timeline places a message by (session-record `echoOf`). */
function isInput(item: TranscriptMessage, input: Pick<PendingPrompt, 'id' | 'text' | 'received'>): boolean {
  // Only a delivery the host received names itself by the messages in its envelope.
  return matchesDeliveryIdentity({ id: input.id, text: input.received ? input.text : '' },
    { id: item.id, text: item.text, clientMessageId: typeof item._meta?.guguClientMessageId === 'string' ? item._meta.guguClientMessageId : null });
}

const normalizedPromptText = (text: string) => text.replace(/\s+/g, ' ').trim();

/** A new history seed or an unrelated active turn is not a receipt for this input. */
function findPendingPromptEcho(prompt: PendingPrompt, turns: readonly TranscriptTurn[]): { turnId: string; itemId: string } | undefined {
  const promptText = normalizedPromptText(prompt.text);
  const baseline = new Set(prompt.baselineMessageIds?.map(nativeMessageKey));
  const before = turns.findIndex(turn => turn.id === prompt.afterTurnId);
  // Persisting a runtime turn renumbers its display prefix. Its native user identity remains the same anchor.
  const anchor = before >= 0 || prompt.afterTurnId === undefined ? before : turns.findLastIndex(turn =>
    turn.items.some(item => item.kind === 'message' && item.role === 'user' && baseline.has(nativeMessageKey(item.id))));
  const matches = (item: TranscriptTurn['items'][number], index: number) => {
    if (item.kind !== 'message' || item.role !== 'user') return false;
    if (isInput(item, prompt)) return true;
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
export function inputSendLook(status: InputSendStatus | undefined): 'sending' | 'delivered' | 'failed' | 'awaiting-choice' | null {
  if (!status) return null;
  if (status.state === 'awaiting-choice') return 'awaiting-choice';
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

/** Receipts and messages held for a person's choice have no running turn. */
function noRunningTurn(input: PendingPrompt): boolean {
  return input.delivery?.state === 'awaiting-choice' || endedDelivery(input) || takenDelivery(input);
}

export function pendingPromptLanded(prompt: PendingPrompt, turns: readonly TranscriptTurn[]): boolean {
  return findPendingPromptEcho(prompt, turns) !== undefined;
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
  const pending = prompt ?? incoming.find(input => !noRunningTurn(input) && !pendingPromptLanded(input, committed));
  return pending ? `pending:${pending.id}:turn` : committed.at(-1)?.id;
}

/**
 * The running turn with what the page itself still has to draw: the person's message on its way (`prompt`), and a host
 * row the timeline has not drawn yet (`incoming`: a host that does not tell its timeline of inserts, or a page a frame
 * ahead of it). Both go last: where a message stands is the timeline's to say (session-record `inserts.ts`).
 */
export function activeTurnWithInputs(turn: TranscriptTurn | null, prompt: PendingPrompt | null, incoming: readonly PendingPrompt[], committed: readonly TranscriptTurn[] = []): TranscriptTurn | null {
  const waiting = incoming.filter(input => !pendingPromptLanded(input, turn ? [turn] : []));
  const active = activeTurnWithPending(turn, prompt, committed);
  if (!waiting.length) return active;
  const rows = waiting.flatMap(input => pendingPromptTurn(input).items);
  return active ? { ...active, items: [...active.items, ...rows] } : { ...pendingPromptTurn(waiting[0]), items: rows };
}

/** A host row's message is on the timeline (the host's insert, or the record's copy): its receipt is drawn on it. */
export function projectPendingMessages(committed: readonly TranscriptTurn[], active: TranscriptTurn | null, incoming: readonly PendingPrompt[], cache?: PendingMessageProjectionCache): {
  committed: readonly TranscriptTurn[]; active: TranscriptTurn | null; waiting: readonly PendingPrompt[];
} {
  if (!incoming.length) return { committed, active, waiting: incoming };
  const all = active ? [...committed, active] : committed;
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
  const landed = landedIn(cache, incoming);
  for (const input of incoming) {
    // `isInput`, with a committed message's envelope read once (`native`) instead of on every streamed token.
    const ids = input.received ? sourceMessageIds(input.text) : [];
    const locate = () => {
      for (let i = native.length - 1; i >= 0; i--) {
        const { turn, messages } = native[i];
        const match = messages.findLast(({ item, sourceIds }) => isInput(item, { id: input.id, text: '' }) || (ids.length > 0 && ids.every(id => sourceIds.has(id))));
        if (match) return { turnId: turn.id, itemId: match.item.id };
      }
    };
    const match = locate() ?? (ids.length ? undefined : findPendingPromptEcho(input, all));
    if (match) { bindings.set(`${match.turnId}\0${match.itemId}`, input); landed.add(input.id); }
    else if (!landed.has(input.id)) waiting.push(input);
  }
  if (!bindings.size) return { committed, active, waiting };
  return { committed: committed.map(decorate), active: active ? decorate(active) : null, waiting };

  function decorate(turn: TranscriptTurn): TranscriptTurn {
    const inputs = turn.items.map(item => bindings.get(`${turn.id}\0${item.id}`));
    const previous = turn === active ? undefined : cache?.get(turn);
    if (previous && previous.inputs.length === inputs.length && previous.inputs.every((input, index) => input === inputs[index])) return previous.turn;
    // In an agent's turn the message is positive delivery evidence, even when that turn ended in an error; standing as
    // a turn of its own it is the host's row, drawn with whatever the host says of it.
    const items = turn.items.map((item, index) => {
      const input = inputs[index];
      return input?.delivery && (input.delivery.state !== 'unknown' || turn.id === `pending:${input.id}:turn`) ? { ...item, sendStatus: input.delivery } : item;
    });
    const result = items.some((item, index) => item !== turn.items[index]) ? { ...turn, items } : turn;
    if (turn !== active) cache?.set(turn, { inputs, turn: result, native: previous?.native });
    return result;
  }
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
