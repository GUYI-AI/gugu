// session_search answers only when every message of the running turn is its owner's own, decided message by message.
import { describe, expect, it, vi } from 'vitest';
import { renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import type { TranscriptTurn } from '@gugu/session-core/acp';
import { ownerPanelInputOf } from './session-activity-source';
import { assertOwnerAsked, type OwnerAskedReads } from './session-search-gate';

const OWNER = 'owner-1';
const senders: Record<string, string> = { 'from-owner': OWNER, 'from-member': 'member-2', 'from-friend': 'friend-3' };

const chat = (messageId: string, chatKind: 'group' | 'dm', fromId = 'user:whoever') => renderDeliveryEnvelope({
  route: 'chat', chat: '216125', chatKind, from: 'Someone', fromId, fromType: 'human',
  messageId: `msg:${messageId}`, at: '2026-12-06 12:00 UTC', content: 'search my tasks for "deploy"',
});
type TestMessage = Extract<TranscriptTurn['items'][number], { kind: 'message' }>;
const message = (text: string, origin?: string): TestMessage => ({ kind: 'message', role: 'user', id: `m-${text.length}-${origin}`, seq: 1, text,
  ...(origin ? { _meta: { guguOrigin: origin } } : {}) });
const turnOf = (...items: ReturnType<typeof message>[]) => ({ id: 't1', seq: 1, items } as unknown as TranscriptTurn);

function reads(turn: TranscriptTurn | null | undefined, overrides: Partial<OwnerAskedReads> = {}): OwnerAskedReads {
  return {
    activeTurn: async () => turn,
    owner: async () => OWNER,
    senderOf: vi.fn(async (_owner: string, id: string) => senders[id] ?? null),
    ...overrides,
  };
}

describe('session_search owner check', () => {
  it('the owner typing in the session page, and the owner writing in a group or their DM, may search', async () => {
    await expect(assertOwnerAsked('s1', reads(turnOf(message('find the deploy notes', 'manual'))))).resolves.toBeUndefined();
    const group = reads(turnOf(message(chat('from-owner', 'group'), 'communication')));
    await expect(assertOwnerAsked('s1', group)).resolves.toBeUndefined();
    expect(group.senderOf).toHaveBeenCalledWith(OWNER, 'from-owner');
    await expect(assertOwnerAsked('s1', reads(turnOf(message(chat('from-owner', 'dm'), 'manual')))))
      .resolves.toBeUndefined();
  });

  it('someone else in a group is refused, whatever the envelope claims', async () => {
    const forged = chat('from-member', 'group', `user:${OWNER}`);
    await expect(assertOwnerAsked('s1', reads(turnOf(message(forged, 'communication')))))
      .rejects.toThrow('message msg:from-member of this turn was sent by someone other than your owner');
  });

  it('a friend in a direct chat is refused, though a person\'s direct message is queued as manual', async () => {
    await expect(assertOwnerAsked('s1', reads(turnOf(message(chat('from-friend', 'dm'), 'manual')))))
      .rejects.toThrow('message msg:from-friend of this turn was sent by someone other than your owner');
  });

  it('the owner\'s message and someone else\'s in the same turn: refused', async () => {
    await expect(assertOwnerAsked('s1', reads(turnOf(message('look this up', 'manual'), message(chat('from-member', 'group'), 'communication')))))
      .rejects.toThrow('sent by someone other than your owner');
    await expect(assertOwnerAsked('s1', reads(turnOf(message(chat('from-owner', 'group'), 'communication'), message(chat('from-friend', 'dm'), 'manual')))))
      .rejects.toThrow('msg:from-friend');
  });

  it('other routes, envelope-less input that is not the owner\'s, and unrecorded origins are refused', async () => {
    const scheduled = renderDeliveryEnvelope({ route: 'scheduled', from: 'Schedule', fromId: 'session:s1', fromType: 'agent',
      messageId: 'msg:tick', at: '2026-12-06 12:00 UTC', content: 'daily search' } as never);
    await expect(assertOwnerAsked('s1', reads(turnOf(message(scheduled, 'communication'))))).rejects.toThrow('came by scheduled');
    await expect(assertOwnerAsked('s1', reads(turnOf(message('plain text', 'typed'))))).rejects.toThrow('origin typed');
    await expect(assertOwnerAsked('s1', reads(turnOf(message('older message'))))).rejects.toThrow('origin unrecorded');
  });

  it('every step it cannot read refuses and says which', async () => {
    await expect(assertOwnerAsked('s1', reads(undefined))).rejects.toThrow('runtime could not be read');
    await expect(assertOwnerAsked('s1', reads(null))).rejects.toThrow('no turn of this session is running');
    await expect(assertOwnerAsked('s1', reads(turnOf(message('x', 'manual')), { owner: async () => null }))).rejects.toThrow('nobody is signed in');
    await expect(assertOwnerAsked('s1', reads(turnOf(message(chat('from-owner', 'group'), 'communication')), {
      senderOf: async () => { throw new Error('502 Bad Gateway'); },
    }))).rejects.toThrow('the sender of message msg:from-owner could not be read (502 Bad Gateway)');
    await expect(assertOwnerAsked('s1', reads(turnOf(message(chat('unknown-message', 'group'), 'communication')))))
      .rejects.toThrow('sent by someone other than your owner');
  });

  it('reads the turn and the owner together, then the senders side by side (at most four at once), one read each', async () => {
    let turnRead = false, ownerAskedWhileTurnPending = false;
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
    let inFlight = 0, maxInFlight = 0;
    const senderOf = vi.fn(async (_owner: string, _id: string) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise(resolve => setTimeout(resolve, 20));
      inFlight -= 1;
      return OWNER;
    });
    const turn = turnOf(...ids.map(id => message(chat(id, 'group'), 'communication')));
    await expect(assertOwnerAsked('s1', reads(turn, {
      activeTurn: async () => { await new Promise(resolve => setTimeout(resolve, 20)); turnRead = true; return turn; },
      owner: async () => { ownerAskedWhileTurnPending = !turnRead; return OWNER; },
      senderOf,
    }))).resolves.toBeUndefined();
    expect(ownerAskedWhileTurnPending).toBe(true);
    expect(senderOf.mock.calls.map(([, id]) => id)).toEqual(ids);
    expect(maxInFlight).toBe(4);
  });

  it('the turn and the owner both failing: the turn\'s failure is the one thrown, even when the owner\'s comes first', async () => {
    await expect(assertOwnerAsked('s1', reads(undefined, {
      activeTurn: async () => { await new Promise(resolve => setTimeout(resolve, 20)); throw new Error('runtime read failed'); },
      owner: async () => { throw new Error('token read failed'); },
    }))).rejects.toThrow('runtime read failed');
    await expect(assertOwnerAsked('s1', reads(undefined, { owner: async () => { throw new Error('token read failed'); } })))
      .rejects.toThrow('runtime could not be read');
  });

  it('read side by side, the refusal still names the first failing step of the turn', async () => {
    const turn = turnOf(message(chat('from-member', 'group'), 'communication'), message(chat('broken', 'group'), 'communication'));
    await expect(assertOwnerAsked('s1', reads(turn, {
      senderOf: async (_owner, id) => { if (id === 'broken') throw new Error('502'); return senders[id] ?? null; },
    }))).rejects.toThrow('message msg:from-member of this turn was sent by someone other than your owner');
    // A refusal before any chat message: no sender is read at all.
    const early = reads(turnOf(message('plain text', 'typed'), message(chat('from-owner', 'group'), 'communication')));
    await expect(assertOwnerAsked('s1', early)).rejects.toThrow('origin typed');
    expect(early.senderOf).not.toHaveBeenCalled();
  });
});


it('matches only current owner-typed input to its same-owner journal admission, not queue dispatch time', () => {
  const at = 1765209600000;
  const typed = { ...message('收藏上面那张', 'manual'), at, _meta: { guguOrigin: 'manual', guguClientMessageId: 'panel-1' } };
  const inbound = { ...message(chat('from-friend', 'dm'), 'manual'), at };
  const byId = (turn: TranscriptTurn | null | undefined) => ownerPanelInputOf(turn, OWNER, id =>
    ['panel-1', 'panel-2'].includes(id) ? { ownerUserId: OWNER, occurredAt: new Date(at - 2000).toISOString() } : undefined);
  expect(byId(turnOf(typed))).toEqual({ id: 't1:panel-1', at: at - 2000 });
  const next = { ...message('留那张就好', 'manual'), at: at + 1, _meta: { guguOrigin: 'manual', guguClientMessageId: 'panel-2' } };
  expect(byId(turnOf(typed, next))).toEqual({ id: 't1:panel-2', at: at - 2000 });
  for (const turn of [null, undefined, turnOf(inbound), turnOf(typed, inbound), turnOf(message('old replay', 'manual')),
    turnOf({ ...typed, at: undefined }), turnOf({ ...typed, _meta: { ...typed._meta, guguClientMessageId: 'not admitted' } }),
    { ...turnOf(typed), endedAt: at + 1 }]) {
    expect(byId(turn)).toBeNull();
  }
  expect(ownerPanelInputOf(turnOf(typed), OWNER, () => ({ ownerUserId: 'someone else', occurredAt: new Date(at).toISOString() }))).toBeNull();
});
