/**
 * 乐观行:已经发出、真的那一轮还没开出来的那一句。
 *
 * 转录(ChatRoot)与对话左缘的时间线都把它当成一轮来画,所以「它长什么样」只在这里定一次 ——
 * 两处各拼一份,交接给真的那一轮时总有一处对不上(位置跳、刻度晚到)。
 */
import type { ChatAttachment, InputSendStatus, TranscriptTurn, TurnProcessItem } from '@session-chat/model';
import { matchesDeliveryIdentity } from '@gugu/core/local/agent/deliveryIdentity';
import { DELIVERY_META, type InHistory, type InsertDelivery } from '@gugu/session-core/session-record/contract';
import { insertTurnId } from '@gugu/session-core/session-record/inserts';

export type PendingPrompt = {
  id: string;
  text: string;
  attachments?: ChatAttachment[];
  /** The comments sent with it, drawn as its turn will draw them. */
  annotations?: readonly import('@gugu/session-core/acp/client').TurnAnnotation[];
  /** Position and date of the input, retained when the runtime takes it over. */
  sentAt?: number;
  /** A host queue row: new history (a seed while the session attaches) does not take it, only its own turn does. */
  held?: boolean;
  /** Its session is still starting (the lifecycle's own state): the live line says so instead of the working label. */
  starting?: TurnProcessItem['starting'];
  /** Ordinary sender custody, kept here until this exact input is visible in the transcript. */
  delivery?: InputSendStatus;
  /** Host-owned incoming delivery, with its original envelope and sender. */
  received?: boolean;
  /** Where its host's row stands, once this page saw one. */
  hostSequence?: number;
  /** The sender's own copy (a refusal, or an input its host does not hold yet): rebuilt from the outbox, never retained as a host receipt. */
  fromSender?: boolean;
  /** The person's stop holds it on the host: nothing runs for it until the stop lets go (no process row). */
  stopped?: boolean;
  /** What its host says the session's history shows of it: it is drawn there, once the page holds that turn, never here. */
  inHistory?: InHistory;
};

/** Whether `turns` show the input: a person's message carrying its id (its own, its client id, or a command turn's), or,
 * for a delivery the host received (`received`), the ids of the messages its envelope carries. By ids alone, never words. */
export function inputShown(input: string | Pick<PendingPrompt, 'id' | 'text' | 'received'>, turns: readonly TranscriptTurn[]): boolean {
  return turns.some(turn => turn.items.some(item => showsInput(item, input)));
}

/**
 * Whether the timeline has taken a sent input over from the page's copy (`PendingPrompt`): a turn of the agent shows it
 * (the one running, or one that ran), or its own insert turn shows it where no run follows (failed, unknown, held for
 * the person's choice). Shown in its insert turn on its way, it is not yet: the copy still draws the process row of the
 * turn it starts (`activeTurnWithPending` draws only that row then), until the agent's turn takes over. Dropped on the
 * insert alone, that row went for a frame and came back with the turn.
 */
export function inputTakenOver(input: string | Pick<PendingPrompt, 'id' | 'text' | 'received'>, turns: readonly TranscriptTurn[]): boolean {
  const id = typeof input === 'string' ? input : input.id;
  return turns.some(turn => turn.items.some(item => showsInput(item, input) && item.kind === 'message'
    && (turn.id !== insertTurnId(id) || noRunFollows(item._meta?.[DELIVERY_META] as InsertDelivery | undefined))));
}

function noRunFollows(delivery: InsertDelivery | undefined): boolean {
  return delivery?.state === 'failed' || delivery?.state === 'unknown' || delivery?.state === 'awaiting-choice';
}

function showsInput(item: TranscriptTurn['items'][number], input: string | Pick<PendingPrompt, 'id' | 'text' | 'received'>): boolean {
  const { id, text } = typeof input === 'string' ? { id: input, text: '' } : { id: input.id, text: input.received ? input.text : '' };
  return item.kind === 'message' && item.role === 'user'
    && matchesDeliveryIdentity({ id, text }, { id: item.id, text: item.text, clientMessageId: typeof item._meta?.guguClientMessageId === 'string' ? item._meta.guguClientMessageId : null });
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

/** Keep the input visible when a native turn starts before its user-message echo arrives. */
function activeTurnWithPending(turn: TranscriptTurn | null, prompt: PendingPrompt | null, committed: readonly TranscriptTurn[] = []): TranscriptTurn | null {
  if (!prompt) return turn;
  // History already draws the input: keep only its running header until the live turn takes over, or it is drawn twice.
  if (!turn) {
    const pending = pendingPromptTurn(prompt);
    if (inputShown(prompt.id, committed)) pending.items = [];
    return pending;
  }
  if (!prompt.delivery || inputShown(prompt.id, [...committed, turn])) return turn;
  const { items } = pendingPromptTurn(prompt);
  return { ...turn, items: turn.items.some(item => item.kind === 'message' && item.role === 'user')
    ? [...turn.items, ...items] : [...items, ...turn.items] };
}

/**
 * A page opened during startup or retry may have no sender copy at all. The host already drew its
 * insert in history. While it is being received, only the untimed header belongs in the live tier.
 */
export function startingInsert(turn: TranscriptTurn | undefined): TranscriptTurn | null {
  const item = turn?.items[0];
  if (!turn || item?.kind !== 'message' || turn.id !== insertTurnId(item.id)) return null;
  const delivery = item._meta?.[DELIVERY_META] as InsertDelivery | undefined;
  return delivery?.state === 'receiving' ? { ...turn, items: [], sending: true } : null;
}

/** Empty previous process headers must collapse when the pending row first becomes visible, not at native echo. */
export function latestVisibleTurnId(active: TranscriptTurn | null, committed: readonly TranscriptTurn[],
  prompt: PendingPrompt | null, incoming: readonly PendingPrompt[] = []): string | undefined {
  if (active) return active.id;
  const pending = prompt ?? incoming.find(input => !noRunningTurn(input) && !inputShown(input, committed));
  return pending ? insertTurnId(pending.id) : committed.at(-1)?.id;
}

/**
 * The running turn with what the page itself still has to draw: the person's message on its way (`prompt`), and the rows
 * it draws itself (`waiting`, from `withPageRows`: the rows the timeline does not show). Both go last: where a message
 * stands is the timeline's to say (session-record `inserts.ts`).
 */
export function activeTurnWithInputs(turn: TranscriptTurn | null, prompt: PendingPrompt | null, waiting: readonly PendingPrompt[], committed: readonly TranscriptTurn[] = []): TranscriptTurn | null {
  const active = activeTurnWithPending(turn, prompt, committed);
  if (!waiting.length) return active;
  const rows = waiting.flatMap(input => pendingPromptTurn(input).items);
  return active ? { ...active, items: [...active.items, ...rows] } : { ...pendingPromptTurn(waiting[0]), items: rows };
}

/**
 * What `withPageRows` keeps across reads: the ids of the page's rows whose message the timeline showed, for as long as
 * the page still has the row, and each committed turn as drawn with the rows of one read, the same object while they did not change.
 */
export type PageRowsMemory = { shown: Set<string>; turns: WeakMap<TranscriptTurn, { incoming: readonly PendingPrompt[]; turn: TranscriptTurn }> };

export const pageRowsMemory = (): PageRowsMemory => ({ shown: new Set(), turns: new WeakMap() });

/**
 * The page's own rows (`incoming`: on a host that does not draw its held messages, `hostEmitsInserts`) against the
 * timeline. A row whose message the timeline shows (`inputShown`) is that message from then on: the message carries the
 * row's delivery, as an insert's echo carries the insert's (session-record `withInserts`), so an agent's delivery stays
 * a card in its place while the host still holds it. A later history window without the message does not bring the
 * row back (`memory.shown`). What is left is `waiting`: the rows the page still draws itself (`activeTurnWithInputs`).
 */
export function withPageRows({ committed, active }: { committed: readonly TranscriptTurn[]; active: TranscriptTurn | null },
  incoming: readonly PendingPrompt[], memory: PageRowsMemory = pageRowsMemory()): {
  committed: readonly TranscriptTurn[]; active: TranscriptTurn | null; waiting: readonly PendingPrompt[];
} {
  const { shown } = memory;
  for (const id of shown) if (!incoming.some(input => input.id === id)) shown.delete(id);
  if (!incoming.length) return { committed, active, waiting: incoming };
  const carry = (turn: TranscriptTurn): TranscriptTurn => {
    const kept = turn === active ? undefined : memory.turns.get(turn);
    if (kept?.incoming === incoming) return kept.turn;
    const items = turn.items.map(item => {
      // One message can carry several deliveries handed over at once: each of their rows is shown by it.
      const inputs = incoming.filter(one => showsInput(item, one));
      for (const one of inputs) shown.add(one.id);
      const [input] = inputs;
      if (!input || item.kind !== 'message') return item;
      if (!input.delivery || !(input.inHistory === 'shown' || deliveryShownIn(turn, input.id, input.delivery.state))) return item;
      return { ...item, sendStatus: input.id === item.id ? input.delivery : { ...input.delivery, input: input.id } };
    });
    const result = items.some((item, index) => item !== turn.items[index]) ? { ...turn, items } : turn;
    if (turn !== active) memory.turns.set(turn, { incoming, turn: result });
    return result;
  };
  const next = committed.map(carry);
  return { committed: next.every((turn, index) => turn === committed[index]) ? committed : next, active: active && carry(active),
    waiting: incoming.filter(input => !input.inHistory && !shown.has(input.id)) };
}

/** Each turn with its held messages' delivery (`heldSendStatus`), the same turn object while it has none or they did not change. */
export type HeldDeliveryCache = WeakMap<TranscriptTurn, TranscriptTurn>;

/**
 * A message the host holds (its insert, #5882) carries where its delivery stands on its item (`DELIVERY_META`): it is
 * drawn as that message's send status. The host is its one writer; the page keeps no copy of it.
 */
export function withHeldDeliveries(committed: readonly TranscriptTurn[], active: TranscriptTurn | null,
  failureText: (failure: string) => string = failure => failure, cache?: HeldDeliveryCache): {
  committed: readonly TranscriptTurn[]; active: TranscriptTurn | null;
} {
  const next = committed.map(turn => withHeldDelivery(turn, failureText, cache));
  return { committed: next.every((turn, index) => turn === committed[index]) ? committed : next, active: active && withHeldDelivery(active, failureText) };
}

function withHeldDelivery(turn: TranscriptTurn, failureText: (failure: string) => string, cache?: HeldDeliveryCache): TranscriptTurn {
  const kept = cache?.get(turn);
  if (kept) return kept;
  const items = turn.items.map(item => {
    const delivery = item.kind === 'message' && item.role === 'user' ? item._meta?.[DELIVERY_META] as InsertDelivery | undefined : undefined;
    return delivery && deliveryShownIn(turn, item.id, delivery.state) ? { ...item, sendStatus: heldSendStatus(delivery, failureText) } : item;
  });
  const result = items.some((item, index) => item !== turn.items[index]) ? { ...turn, items } : turn;
  cache?.set(turn, result);
  return result;
}

/** Whether message `id`'s delivery is drawn in `turn`: in an agent's turn the message is positive delivery evidence, so
 * unknown is said only of one standing on its own (its insert turn), or where its host says that turn is no evidence (`InHistory`). */
function deliveryShownIn(turn: TranscriptTurn, id: string, state: InputSendStatus['state'] | InsertDelivery['state']): boolean {
  return state !== 'unknown' || turn.id === insertTurnId(id);
}

/** The host's word for a held message's delivery, as the page draws it; its failure as the person reads it (`failureText`). */
export function heldSendStatus(delivery: InsertDelivery, failureText: (failure: string) => string = failure => failure): InputSendStatus {
  if (delivery.state === 'failed') return { state: 'failed', retryable: delivery.resendable, error: failureText(delivery.failure) };
  if (delivery.state === 'unknown') return { state: 'unknown', retryable: delivery.resendable, ...(delivery.failure ? { error: failureText(delivery.failure) } : {}) };
  return { state: delivery.state, ...(delivery.state === 'awaiting-choice' && delivery.returnable ? { returnable: true } : {}) };
}

/** 乐观行画成的那一轮:只有人说的那一句。 */
export function pendingPromptTurn(prompt: PendingPrompt): TranscriptTurn {
  return {
    id: insertTurnId(prompt.id),
    sending: true,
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
