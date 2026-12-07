/**
 * @@@rv-marker - what an element on the page says it is, in one vocabulary the page and render-verify both read.
 *
 * The page draws a person's message from this marker (InputSendStatus picks its look by `state`), and render-verify reads
 * the same marker from the row list and from the DOM (`data-rv-*`), so what is checked is what is drawn. The vocabulary is
 * closed: adding a state word changes the model render-verify judges against.
 *
 * Only one kind so far, `said`: something a person sent (typed in the composer, or a Gugu delivery from a person).
 *   sending        — the host still holds it: queued or being handed to the agent.
 *   taken          — the host settled it as taken by the agent; the record has no copy of it yet (#4855).
 *   echoed         — the record's own copy of it.
 *   echoed-unknown — the record's copy, while the host's receipt for it is still unknown.
 *   failed         — it did not reach the agent (failed, or unknown with no copy in the record); resend in place.
 * The person sees three looks (#4915): sending → 发送中; taken, echoed → 已送达 (nothing drawn); failed, echoed-unknown →
 * 失败并就地重发. A message with no receipt draws no look at all (a session's first input shows the running line instead).
 */
import type { ChatMessage } from '@session-chat/model';
import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';

export type SaidState = 'sending' | 'taken' | 'echoed' | 'echoed-unknown' | 'failed';
export type RvMarker = { kind: 'said'; id: string; state: SaidState };

/** The look a state is drawn with (#4915). */
export const SAID_LOOK: Record<SaidState, 'sending' | 'delivered' | 'failed'> = {
  sending: 'sending', taken: 'delivered', echoed: 'delivered', 'echoed-unknown': 'failed', failed: 'failed',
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
  // An optimistic row is the input itself (pending-prompt.ts `pendingPromptTurn`); a record's copy has its own id.
  const recorded = clientId !== item.id;
  const receipt = item.sendStatus?.state;
  // A receipt still in flight is sending, the record's copy or not; an optimistic row with no receipt yet is still the
  // sender's (a session's first input while it starts).
  const inFlight = receipt === 'sending' || receipt === 'receiving' || receipt === 'waiting';
  const state: SaidState = receipt === 'failed' || (receipt === 'unknown' && !recorded) ? 'failed'
    : receipt === 'unknown' ? 'echoed-unknown'
      : inFlight ? 'sending'
        : recorded ? 'echoed'
          : receipt === 'accepted' ? 'taken' : 'sending';
  return { kind: 'said', id, state };
}

/** The marker printed on the element that draws it. */
export function rvAttributes(marker: RvMarker | null): Record<string, string | undefined> {
  return marker ? { 'data-rv-kind': marker.kind, 'data-rv-id': marker.id, 'data-rv-state': marker.state } : {};
}
