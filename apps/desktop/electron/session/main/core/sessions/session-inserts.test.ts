import { renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { describe, expect, it, vi } from 'vitest';
import type { TranscriptItem, TranscriptTurn } from '@gugu/session-core/acp';
import type { LifeView } from '@shared/core/sessions/session-life';

let view: LifeView;
vi.mock('./session-life', () => ({ sessionLife: () => ({ read: () => view }) }));
vi.mock('./session-row-readers', () => ({ sessionRuntime: (sessionId: string) => sessionId.startsWith('pty-') ? 'pty' : 'acp' }));
vi.mock('./host-session-feeds', () => ({ onSessionLifeView: () => () => undefined }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

const { runningTurnIs, sessionInserts, turnAsDrawn, turnEnded } = await import('./session-inserts');
const { log } = await import('@main/lib/logger');
const { drawnWith } = await import('@gugu/session-core/session-record/inserts');

const envelope = (id: string) => renderDeliveryEnvelope({ route: 'session-direct', from: 'Sender', fromType: 'agent', fromId: 'session:sender',
  messageId: `msg:${id}`, at: '2026-12-17 16:00 UTC+8', content: 'hello' });
type Row = { id: string; state: 'queued' | 'dispatching' | 'accepted' | 'failed' | 'unknown'; waits?: true; held?: true };
const lifeOf = (sessionId: string, rows: Row[], hold: LifeView['hold'] = null) => ({ sessionId, version: 1,
  kind: hold ? 'failed' : 'ready', stage: null, hold, failure: hold ? { at: null, message: 'start failed', cause: { name: 'Error', message: 'start failed' } } : null, lastExit: null, nativeSession: null,
  pending: { count: rows.length, items: rows.map((row, i) => ({ seq: i + 1, messageId: row.id, preview: 'hello', text: envelope(row.id),
    kind: 'session-direct' as const, sentAt: 4000, state: row.state, failure: null,
    ...(row.waits ? { waits: true } : {}), ...(row.held ? { held: true } : {}) })) } }) as unknown as LifeView;
// The runtime's own copy of a message it submitted, named by the message id (`createSubmittedPromptMessage`).
const submitted = (id: string): TranscriptItem => ({ kind: 'message', id: `native-${id}`, seq: 0, role: 'user', text: envelope(id),
  _meta: { guguClientMessageId: id } });
const turn = (id: string, items: TranscriptItem[], ended = false): TranscriptTurn => ({ id, seq: 1, initiator: 'user', startedAt: 1000, items,
  ...(ended ? { endedAt: 2000, outcome: { kind: 'done' as const } } : {}) });
const tool = (id: string): TranscriptItem => ({ kind: 'execute-tool-call', id, seq: 1, toolCallId: id, title: id, status: 'done' });
const holds = (sessionId: string, id: string) => sessionInserts(sessionId).some((one) => one.insert.id === id);

describe('the host lets go of a message on its own once the turn that took it ends', () => {
  it('when that turn is committed while a later turn runs', () => {
    view = lifeOf('late-commit', [{ id: 'a', state: 'dispatching' }]);
    expect(holds('late-commit', 'a')).toBe(true);
    // Taken while nothing ran: it stands on its own until the turn that took it has it.
    view = lifeOf('late-commit', []);
    expect(holds('late-commit', 'a')).toBe(true);
    runningTurnIs('late-commit', turn('A', [submitted('a')]));
    // B's own message was sent after `a`: a turn starts at the send of the message that opens it.
    runningTurnIs('late-commit', { ...turn('B', [submitted('b')]), startedAt: 5000 });
    // A's commit arrives while B runs (a late tail, a background command that ends).
    turnEnded('late-commit', turn('A', [submitted('a')], true));
    expect(holds('late-commit', 'a')).toBe(false);
  });

  it('not when an earlier turn ends before the one that takes it starts', () => {
    view = lifeOf('early-end', [{ id: 'a', state: 'dispatching' }]);
    expect(holds('early-end', 'a')).toBe(true);
    view = lifeOf('early-end', []);
    expect(holds('early-end', 'a')).toBe(true);
    turnEnded('early-end', turn('A0', [submitted('earlier')], true));
    expect(holds('early-end', 'a')).toBe(true);
  });
});

describe('a message the host lets go of without any turn taking it', () => {
  it('is gone for good once its session failed to start and the person discarded it', () => {
    // The session failed to start: the row stays queued, held by the failure, until the person chooses.
    view = lifeOf('failed-start', [{ id: 'a', state: 'queued' }], 'start-failed');
    expect(holds('failed-start', 'a')).toBe(true);
    // The person discards it: the host lets go, and no turn ever shows it.
    view = lifeOf('failed-start', []);
    for (const id of ['T1', 'T2']) {
      runningTurnIs('failed-start', turn(id, [submitted(`other-${id}`)]));
      turnEnded('failed-start', turn(id, [submitted(`other-${id}`)], true));
    }
    expect(holds('failed-start', 'a')).toBe(false);
  });
});

// Every way a row leaves the session life view (`lifeStore.unaccepted`: queued, dispatching, failed, unknown), each
// followed by turns that do not show it: the host keeps it only while a turn may still show it.
describe('every way a row leaves the life view', () => {
  const twoTurns = (sessionId: string) => {
    for (const id of ['T1', 'T2']) {
      runningTurnIs(sessionId, turn(id, [submitted(`other-${id}`)]));
      turnEnded(sessionId, turn(id, [submitted(`other-${id}`)], true));
    }
  };

  it('stopped while it was being sent: it goes back to the queue, held by the stop, and is not drawn in the conversation', () => {
    view = lifeOf('stop-send', [{ id: 'a', state: 'dispatching' }]);
    expect(holds('stop-send', 'a')).toBe(true);
    view = lifeOf('stop-send', [{ id: 'a', state: 'queued', held: true }], 'user-stop');
    expect(holds('stop-send', 'a')).toBe(false);
    // The person discards it from the queue.
    view = lifeOf('stop-send', []);
    twoTurns('stop-send');
    expect(holds('stop-send', 'a')).toBe(false);
  });

  it('in flight when its session restarted: claimed as unknown, then settled by hand', () => {
    view = lifeOf('restart', [{ id: 'a', state: 'dispatching' }]);
    expect(holds('restart', 'a')).toBe(true);
    view = lifeOf('restart', [{ id: 'a', state: 'unknown' }]);
    expect(holds('restart', 'a')).toBe(true);
    view = lifeOf('restart', []);
    twoTurns('restart');
    expect(holds('restart', 'a')).toBe(false);
  });

  it('sent back to the queue from dispatching (its channel lost), waiting there: drawn in the queue only', () => {
    view = lifeOf('requeue', [{ id: 'a', state: 'dispatching' }]);
    expect(holds('requeue', 'a')).toBe(true);
    view = lifeOf('requeue', [{ id: 'a', state: 'queued', waits: true }]);
    expect(holds('requeue', 'a')).toBe(false);
    view = lifeOf('requeue', []);
    twoTurns('requeue');
    expect(holds('requeue', 'a')).toBe(false);
  });

  it('sent back to the queue from dispatching, not waiting, then discarded: no turn ever shows it', () => {
    view = lifeOf('requeue-discard', [{ id: 'a', state: 'dispatching' }]);
    expect(holds('requeue-discard', 'a')).toBe(true);
    view = lifeOf('requeue-discard', [{ id: 'a', state: 'queued' }]);
    expect(holds('requeue-discard', 'a')).toBe(true);
    view = lifeOf('requeue-discard', []);
    twoTurns('requeue-discard');
    expect(holds('requeue-discard', 'a')).toBe(false);
  });
});

describe('where a held message\'s delivery stands', () => {
  const itemOf = (drawn: TranscriptTurn, id: string) => drawn.items.find((item) => item.id === id) as { _meta?: Record<string, unknown> } | undefined;

  it('is drawn with the message, and never written to the journal', () => {
    const running = turn('A', [submitted('earlier')]);
    runningTurnIs('journal', running);
    view = lifeOf('journal', [{ id: 'a', state: 'dispatching' }]);
    expect(holds('journal', 'a')).toBe(true);
    // What readers draw: the message, with where its delivery stands.
    expect(itemOf(drawnWith(running, sessionInserts('journal')), 'a')?._meta).toMatchObject({ guguClientMessageId: 'a', guguDelivery: { state: 'receiving' } });
    // What the journal keeps of the same turn: the message, and no delivery (an item without one was delivered).
    const kept = itemOf(turnAsDrawn('journal', running), 'a');
    expect(kept?._meta).toMatchObject({ guguClientMessageId: 'a' });
    expect(kept?._meta).not.toHaveProperty('guguDelivery');
  });
});

describe('a failed start', () => {
  it('holds a message waiting in the queue as one in the conversation, once: the start failure is the session\'s, not the row\'s', () => {
    view = lifeOf('failed-queue', [{ id: 'a', state: 'queued', waits: true }]);
    expect(holds('failed-queue', 'a')).toBe(false);
    view = lifeOf('failed-queue', [{ id: 'a', state: 'queued', waits: true }], 'start-failed');
    expect(sessionInserts('failed-queue').find((one) => one.insert.id === 'a')?.insert.delivery)
      .toEqual({ state: 'awaiting-choice' });
  });
});

describe('a taken message a later turn does not show', () => {
  it('is said once, with its session, message and turn, and still drawn: never let go of by the clock', () => {
    view = lifeOf('unshown', [{ id: 'a', state: 'dispatching' }]);
    expect(holds('unshown', 'a')).toBe(true);
    view = lifeOf('unshown', []);
    expect(holds('unshown', 'a')).toBe(true);
    const warned = () => vi.mocked(log.warn).mock.calls.filter(([, fields]) => (fields as { sessionId?: string }).sessionId === 'unshown');
    // A turn that started before it was sent (an earlier one, ended late) says nothing.
    turnEnded('unshown', turn('early', [submitted('other')], true));
    expect(warned()).toHaveLength(0);
    for (const id of ['L1', 'L2']) turnEnded('unshown', { ...turn(id, [submitted(`other-${id}`)], true), startedAt: 5000 });
    expect(warned().map(([, fields]) => fields)).toEqual([{ sessionId: 'unshown', messageId: 'a', turnId: 'L1' }]);
    expect(holds('unshown', 'a')).toBe(true);
  });
});

describe('an Agent card\'s opening pair', () => {
  it('is let go of, unsaid, by its command turn: the command is sent under the message id with `:command` after it', () => {
    // A row id as the host writes it (a UUID); its command's item id is the client id it was sent under (`messageEntityId`).
    const id = '7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f';
    view = lifeOf('pair', [{ id, state: 'dispatching' }]);
    expect(holds('pair', id)).toBe(true);
    view = lifeOf('pair', []);
    expect(holds('pair', id)).toBe(true);
    const command: TranscriptItem = { kind: 'message', id: `${id}:command`, seq: 0, role: 'user', text: '/model x', _meta: { guguClientMessageId: `${id}:command` } };
    turnEnded('pair', { ...turn('C', [command], true), startedAt: 5000 });
    expect(holds('pair', id)).toBe(false);
    expect(vi.mocked(log.warn).mock.calls.filter(([, fields]) => (fields as { sessionId?: string }).sessionId === 'pair')).toHaveLength(0);
  });
});

describe('a runtime that dies mid-turn', () => {
  // Its turn never commits through the runtime: the host writes its running copy on the worker's restart
  // (`commitLeftRunningTurns`), and no turn ends here.
  const gone = (rows: Row[], kind: LifeView['kind']) => ({ ...lifeOf('gone', rows), kind }) as LifeView;

  it('ends its turn: the next message stands on its own, and the turn that takes it keeps it', () => {
    view = lifeOf('gone', [{ id: 'e', state: 'dispatching' }]);
    expect(holds('gone', 'e')).toBe(true);
    view = lifeOf('gone', []);
    runningTurnIs('gone', turn('E', [submitted('e')]));
    // The runtime exits: the session is dormant, E's turn with it.
    view = gone([], 'dormant');
    expect(holds('gone', 'e')).toBe(false);
    // The next message restarts the session; it is in no turn of the old runtime.
    view = gone([{ id: 'f', state: 'dispatching' }], 'starting');
    expect(sessionInserts('gone').find((one) => one.insert.id === 'f')?.place).toBeNull();
    view = lifeOf('gone', []);
    const F = { ...turn('F', [submitted('f')]), startedAt: 5000 };
    runningTurnIs('gone', F);
    expect(turnAsDrawn('gone', { ...F, endedAt: 6000, outcome: { kind: 'done' } }).items.map((item) => item.id)).toEqual(['native-f']);
  });
});

describe('a terminal session', () => {
  it('is never held: no timeline draws it and no turn of its would ever let go', () => {
    view = lifeOf('pty-1', [{ id: 'a', state: 'dispatching' }]);
    expect(sessionInserts('pty-1')).toEqual([]);
    view = lifeOf('pty-1', []);
    expect(sessionInserts('pty-1')).toEqual([]);
  });
});

describe('messages sent one after another while the session starts', () => {
  const said = (id: string): TranscriptItem => submitted(id);
  /** `lifeOf` sends every row at 4000: these one after another. */
  const sentInOrder = (sessionId: string, rows: Row[], first = 0) => {
    const life = lifeOf(sessionId, rows);
    return { ...life, pending: { ...life.pending, items: life.pending.items.map((item, i) => ({ ...item, sentAt: 4000 + 100 * (first + i) })) } } as LifeView;
  };

  it('keep that order in the turn the first opens, with one sent before the agent read the second', () => {
    view = sentInOrder('opened', [{ id: 'one', state: 'dispatching' }, { id: 'two', state: 'queued' }]);
    expect(holds('opened', 'two')).toBe(true);
    const running = { ...turn('T', [said('one')]), startedAt: 4000 };
    runningTurnIs('opened', running);
    view = sentInOrder('opened', [{ id: 'two', state: 'dispatching' }, { id: 'three', state: 'queued' }], 1);
    expect(holds('opened', 'three')).toBe(true);
    const ended = { ...running, items: [said('one'), tool('work'), said('two'), said('three')], endedAt: 9000, outcome: { kind: 'done' as const } };
    expect(turnAsDrawn('opened', ended).items.map((item) => item.id)).toEqual(['native-one', 'two', 'three', 'work']);
  });

  it('are not placed in an Agent card\'s command turn, which comes before the card\'s own message', () => {
    view = sentInOrder('card', [{ id: 'card', state: 'dispatching' }, { id: 'two', state: 'queued' }]);
    expect(holds('card', 'two')).toBe(true);
    const command = { kind: 'message', id: 'card:command', seq: 0, role: 'user', text: '/model x', _meta: { guguClientMessageId: 'card:command' } } as TranscriptItem;
    runningTurnIs('card', { ...turn('C', [command]), startedAt: 4000 });
    turnEnded('card', { ...turn('C', [command], true), startedAt: 4000 });
    runningTurnIs('card', { ...turn('T', [said('card')]), startedAt: 4000 });
    expect(sessionInserts('card').find((one) => one.insert.id === 'two')?.place).toMatchObject({ turn: 'T', after: 'native-card' });
  });
});
