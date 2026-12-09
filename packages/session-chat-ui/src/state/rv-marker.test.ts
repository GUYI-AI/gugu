import { describe, expect, it } from 'vitest';
import { renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { inputSendLook } from './pending-prompt';
import { SAID_LOOK, saidMarker } from './rv-marker';
import type { InputSendStatus } from '@session-chat/model';

const delivery = (id: string, fromType: 'human' | 'agent') => renderDeliveryEnvelope({ route: 'chat', from: 'Sender', fromId: 'user:sender',
  fromType, messageId: `msg:${id}`, at: '', chat: 'chat', chatKind: 'group', content: 'note' });
/** An optimistic row says it is one (`pendingPromptTurn`). */
const optimistic = (id: string, text: string, sendStatus?: InputSendStatus) => ({ id, role: 'user' as const, text, sendStatus, _meta: { guguClientMessageId: id, guguOptimistic: true } });
/** A record's copy: it may carry the client id as its own id (F6), and is still the record's copy. */
const recorded = (text: string, sendStatus?: InputSendStatus) => ({ id: 'rec:1', role: 'user' as const, text, sendStatus, _meta: { guguClientMessageId: 'rec:1' } });

describe('rv marker: a person\'s message says what it is, in the states the page draws', () => {
  it('keeps one id from the optimistic row to the record\'s copy: the delivery\'s source id', () => {
    const text = delivery('m1', 'human');
    expect(saidMarker(optimistic('row-1', text, { state: 'receiving' }))).toEqual({ kind: 'said', id: 'm1', state: 'sending', stage: 'waiting' });
    expect(saidMarker(optimistic('row-1', text, { state: 'accepted' }))).toEqual({ kind: 'said', id: 'm1', state: 'taken', stage: 'delivered' });
    expect(saidMarker(recorded(text))).toEqual({ kind: 'said', id: 'm1', state: 'echoed', stage: 'delivered' });
    expect(saidMarker(recorded(text, { state: 'unknown' }))?.state).toBe('echoed-unknown');
    expect(saidMarker(optimistic('row-1', text, { state: 'unknown' }))?.state).toBe('failed');
    expect(saidMarker(optimistic('row-1', text, { state: 'failed' }))?.state).toBe('failed');
  });

  it('marks only what a person sent: not an agent\'s delivery, not the agent\'s own words', () => {
    expect(saidMarker(recorded(delivery('m2', 'agent')))).toBeNull();
    expect(saidMarker({ ...recorded('hi'), role: 'assistant' })).toBeNull();
    expect(saidMarker(optimistic('client-1', 'typed words'))).toEqual({ kind: 'said', id: 'client-1', state: 'held', stage: 'sending' });
  });

  it('draws the same look as before for every receipt (#4915: sending, delivered, failed)', () => {
    const receipts: (InputSendStatus | undefined)[] = [undefined, ...(['sending', 'receiving', 'waiting', 'accepted', 'failed', 'unknown'] as const).map((state) => ({ state }))];
    for (const status of receipts) {
      for (const item of [optimistic('row-1', delivery('m1', 'human'), status), recorded(delivery('m1', 'human'), status)]) {
        // What is drawn: a ring, a failure line, or nothing (delivered and no look both draw nothing).
        const drawn = (look: string | null) => (look === 'delivered' ? null : look);
        expect(drawn(SAID_LOOK[saidMarker(item)!.state]), `${status?.state} on ${item.id}`).toBe(drawn(inputSendLook(status)));
      }
    }
  });
});
