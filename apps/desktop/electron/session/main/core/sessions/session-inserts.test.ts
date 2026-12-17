import { renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { describe, expect, it, vi } from 'vitest';
import type { TranscriptItem, TranscriptTurn } from '@gugu/session-core/acp';
import type { LifeView } from '@shared/core/sessions/session-life';

let view: LifeView;
vi.mock('./session-life', () => ({ sessionLife: () => ({ read: () => view }) }));
vi.mock('./session-pending', () => ({ isLifeSession: () => true }));
vi.mock('./host-session-feeds', () => ({ onSessionLifeView: () => () => undefined }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

const { runningTurnIs, sessionInserts, turnEnded } = await import('./session-inserts');

const envelope = (id: string) => renderDeliveryEnvelope({ route: 'session-direct', from: 'Sender', fromType: 'agent', fromId: 'session:sender',
  messageId: `msg:${id}`, at: '2026-12-17 16:00 UTC+8', content: 'hello' });
const lifeOf = (sessionId: string, rows: { id: string; state: 'dispatching' | 'accepted' }[]) => ({ sessionId, version: 1, kind: 'ready', stage: null,
  hold: null, failure: null, lastExit: null, nativeSession: null,
  pending: { count: rows.length, items: rows.map((row, i) => ({ seq: i + 1, messageId: row.id, preview: 'hello', text: envelope(row.id),
    kind: 'session-direct' as const, sentAt: 4000, state: row.state, failure: null })) } }) as unknown as LifeView;
// The runtime's own copy of a message it submitted, named by the message id (`createSubmittedPromptMessage`).
const submitted = (id: string): TranscriptItem => ({ kind: 'message', id: `native-${id}`, seq: 0, role: 'user', text: envelope(id),
  _meta: { guguClientMessageId: id } });
const turn = (id: string, items: TranscriptItem[], ended = false): TranscriptTurn => ({ id, seq: 1, initiator: 'user', startedAt: 1000, items,
  ...(ended ? { endedAt: 2000, outcome: { kind: 'done' as const } } : {}) });
const holds = (sessionId: string, id: string) => sessionInserts(sessionId).some((one) => one.insert.id === id);

describe('the host lets go of a message on its own once the turn that took it ends', () => {
  it('when that turn is committed while a later turn runs', () => {
    view = lifeOf('late-commit', [{ id: 'a', state: 'dispatching' }]);
    expect(holds('late-commit', 'a')).toBe(true);
    // Taken while nothing ran: it stands on its own until the turn that took it has it.
    view = lifeOf('late-commit', []);
    expect(holds('late-commit', 'a')).toBe(true);
    runningTurnIs('late-commit', turn('A', [submitted('a')]));
    runningTurnIs('late-commit', turn('B', [submitted('b')]));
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
