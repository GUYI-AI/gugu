/**
 * @@@rv-marker - what an element on the page says it is, in one vocabulary the page and render-verify both read.
 *
 * The page draws a person's message from this marker (InputSendStatus picks its look by `state`), and render-verify reads
 * the same marker from the row list and from the DOM (`data-rv-*`), so what is checked is what is drawn. The vocabulary is
 * closed: adding a state word changes the model render-verify judges against.
 *
 * Only one kind so far, `said`: something a person sent (typed in the composer, or a Gugu delivery from a person).
 *   held           — the host holds it and has no receipt for it yet (queued; a session's first input while it starts).
 *   sending        — its receipt is in flight: being handed to the agent.
 *   taken          — the host settled it as taken by the agent; the record has no copy of it yet (#4855).
 *   echoed         — the record's own copy of it.
 *   echoed-unknown — the record's copy, while the host's receipt for it is still unknown.
 *   failed         — it did not reach the agent (failed, or unknown with no copy in the record); resend in place.
 * The person sees three looks (#4915): sending → 发送中; taken, echoed → 已送达 (nothing drawn); failed, echoed-unknown →
 * 失败并就地重发. A held message draws no look, as #4915 draws no status. A delivery waiting in the queue above the composer
 * has no host row in the page's projection; it is drawn in the queue above the composer, not here.
 */
import type { ChatMessage, InputSendStatus } from '@session-chat/model';
import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { DELIVERY_META } from '@gugu/session-core/session-record/contract';

export type SaidState = 'held' | 'sending' | 'taken' | 'echoed' | 'echoed-unknown' | 'failed';
/**
 * The four states a message the person sees has (GUYI-AI/gugu-dev product-docs/behavior/agent-dm-rendering/spec.md §二, 12-08): sending (on its way to the host),
 * waiting (the host has it, the agent has not taken it in: only a host receipt says so, ACP only), delivered, failed.
 * `state` keeps the finer reading the receipts give; `stage` is what the page says the person is shown.
 */
export type MessageStage = 'sending' | 'waiting' | 'delivered' | 'failed';
export type RvMarker = { kind: 'said'; id: string; state: SaidState; stage: MessageStage };

/** The look a state is drawn with (#4915). */
export const SAID_LOOK: Record<SaidState, 'sending' | 'delivered' | 'failed' | null> = {
  held: null, sending: 'sending', taken: 'delivered', echoed: 'delivered', 'echoed-unknown': 'failed', failed: 'failed',
};

/**
 * The marker of a person's message, or null for anything else. Its id is what the person sent, the same before and
 * after the record's copy takes its place: a delivery's source message ids, else the composer's client id.
 */
export function saidMarker(item: Pick<ChatMessage, 'id' | 'role' | 'text' | 'sendStatus' | '_meta' | 'guguDelivery'>): RvMarker | null {
  if (item.role !== 'user') return null;
  // A delivery is a person's only when a person sent it: an agent's, or one whose sender only the host's roster could
  // tell, is another kind of element (not marked yet). A card the page split out of a batch carries its own segment.
  const segments = item.guguDelivery?.segments ?? readDeliveryEnvelope(item.text)?.segments ?? [];
  const people = segments.filter((segment) => segment.facts?.fromType === 'human' && segment.facts.messageId);
  if (segments.length && !people.length && !segments.some((segment) => !segment.facts)) return null;
  const clientId = typeof item._meta?.guguClientMessageId === 'string' ? item._meta.guguClientMessageId : undefined;
  const id = people.map((segment) => segment.facts!.messageId!.replace(/^msg:/, '')).join(',') || clientId || item.id;
  // An optimistic row says it is one (pending-prompt.ts `pendingPromptTurn`), and so does a host's insert (its delivery
  // on it, `DELIVERY_META`, #5882); ids cannot tell: a record's copy of a delivery can carry a client id equal to its own
  // id (12-07 juma3, F6).
  const recorded = item._meta?.guguOptimistic !== true && item._meta?.[DELIVERY_META] === undefined;
  const receipt = item.sendStatus?.state;
  const state = saidState(receipt, recorded);
  const stage: MessageStage = state === 'failed' || state === 'echoed-unknown' ? 'failed'
    : receipt === 'receiving' ? 'waiting'
      : state === 'sending' || state === 'held' ? 'sending' : 'delivered';
  return { kind: 'said', id, state, stage };
}

function saidState(receipt: InputSendStatus['state'] | undefined, recorded: boolean): SaidState {
  if (receipt === 'failed') return 'failed';
  if (receipt === 'unknown') return recorded ? 'echoed-unknown' : 'failed';
  // A receipt still in flight is sending, the record's copy or not; an optimistic row with no receipt yet is held.
  if (receipt === 'sending' || receipt === 'receiving' || receipt === 'waiting') return 'sending';
  if (recorded) return 'echoed';
  return receipt === 'accepted' ? 'taken' : 'held';
}

/** The marker printed on the element that draws it. */
export function rvAttributes(marker: RvMarker | null): Record<string, string | undefined> {
  return marker ? { 'data-rv-kind': marker.kind, 'data-rv-id': marker.id, 'data-rv-state': marker.state, 'data-rv-stage': marker.stage } : {};
}

/**
 * A paragraph (段落): one stretch of the agent's output between two inserts (spec.md §一). Open while it may still
 * change, closed for good once it ran out, was inserted into, stopped or failed. Every row the paragraph draws (its head,
 * its run trace's steps, its outputs, its bubble) carries it, so render-verify reads which paragraph a row belongs to.
 */
export type ParagraphMarker = { id: string; open: boolean };

export function paragraphAttributes(paragraph: ParagraphMarker | undefined): Record<string, string | undefined> {
  return paragraph ? { 'data-rv-paragraph': paragraph.id, 'data-rv-paragraph-state': paragraph.open ? 'open' : 'closed' } : {};
}
