import { describe, expect, it } from 'vitest';
import { renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { inputSendLook } from './pending-prompt';
import { SAID_LOOK, saidMarker } from './rv-marker';
import type { InputSendStatus } from '@session-chat/model';

const delivery = (id: string, fromType: 'human' | 'agent') => renderDeliveryEnvelope({ route: 'chat', from: 'Sender', fromId: 'user:sender',
  fromType, messageId: `msg:${id}`, at: '', chat: 'chat', chatKind: 'group', content: 'note' });
/** An optimistic row is the input itself (`pendingPromptTurn`); a record's copy has its own id. */
const optimistic = (id: string, text: string, sendStatus?: InputSendStatus) => ({ id, role: 'user' as const, text, sendStatus, _meta: { guguClientMessageId: id } });
const recorded = (text: string, sendStatus?: InputSendStatus) => ({ id: 'rec:1', role: 'user' as const, text, sendStatus });

describe('rv marker: a person\'s message says what it is, in the states the page draws', () => {
  it('keeps one id from the optimistic row to the record\'s copy: the delivery\'s source id', () => {
    const text = delivery('m1', 'human');
    expect(saidMarker(optimistic('row-1', text, { state: 'receiving' }))).toEqual({ kind: 'said', id: 'm1', state: 'sending' });
    expect(saidMarker(optimistic('row-1', text, { state: 'accepted' }))).toEqual({ kind: 'said', id: 'm1', state: 'taken' });
    expect(saidMarker(recorded(text))).toEqual({ kind: 'said', id: 'm1', state: 'echoed' });
    expect(saidMarker(recorded(text, { state: 'unknown' }))?.state).toBe('echoed-unknown');
    expect(saidMarker(optimistic('row-1', text, { state: 'unknown' }))?.state).toBe('failed');
    expect(saidMarker(optimistic('row-1', text, { state: 'failed' }))?.state).toBe('failed');
  });

  it('marks only what a person sent: not an agent\'s delivery, not the agent\'s own words', () => {
    expect(saidMarker(recorded(delivery('m2', 'agent')))).toBeNull();
    expect(saidMarker({ ...recorded('hi'), role: 'assistant' })).toBeNull();
    expect(saidMarker(optimistic('client-1', 'typed words'))).toEqual({ kind: 'said', id: 'client-1', state: 'sending' });
  });

  it('draws the same look as before for every receipt (#4915: sending, delivered, failed)', () => {
    const receipts: (InputSendStatus | undefined)[] = [undefined, ...(['sending', 'receiving', 'waiting', 'accepted', 'failed', 'unknown'] as const).map((state) => ({ state }))];
    for (const status of receipts) {
      for (const item of [optimistic('row-1', delivery('m1', 'human'), status), recorded(delivery('m1', 'human'), status)]) {
        const marker = saidMarker(item)!;
        expect(status ? SAID_LOOK[marker.state] : null, `${status?.state} on ${item.id}`).toBe(inputSendLook(status));
      }
    }
  });
});
