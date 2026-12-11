import { expect, it } from 'vitest';
import type { TranscriptTurn } from '../acp/client';
import { projectOwnerNotifications } from './owner-notifications';

const runtime: TranscriptTurn = { id: 'runtime', seq: 0, initiator: 'user', startedAt: 100, items: [
  { kind: 'message', id: 'input', seq: 0, role: 'user', text: 'Investigate', at: 100 },
  { kind: 'message', id: 'reply', seq: 1, role: 'assistant', text: 'Working', at: 200 },
] };
const notice: TranscriptTurn = { id: 'session:turn:s3', seq: 3, initiator: 'agent', startedAt: 300, outcome: { kind: 'done' }, items: [
  { kind: 'message', id: 'session:turn:s3:message:notice', seq: 0, role: 'assistant', text: 'Please review', at: 300,
    ownerNotification: { requestId: '11111111-1111-4111-8111-111111111111', requestHash: 'hash', sourceTurnId: 'runtime' } },
] };

it('shows a durable notification in the exact active turn without changing provider state', () => {
  const projected = projectOwnerNotifications([notice], runtime);
  expect(projected.turns).toEqual([]);
  expect(projected.activeTurn!.items.map(item => item.id)).toEqual(['input', 'reply', notice.items[0]!.id]);
  expect(runtime.items).toHaveLength(2);
  expect(notice.items).toHaveLength(1);
});

it('keeps the same notification identity after the source turn is committed and renumbered', () => {
  const stored = { ...runtime, id: 'session:turn:s4', seq: 4, outcome: { kind: 'done' as const } };
  const projected = projectOwnerNotifications([notice, stored], null, new Map([[stored.id, 'runtime']]));
  expect(projected.turns).toHaveLength(1);
  expect(projected.turns[0]!.items.at(-1)!.id).toBe(notice.items[0]!.id);
  const twice = projectOwnerNotifications([notice, ...projected.turns], null, new Map([[stored.id, 'runtime']]));
  expect(twice.turns[0]!.items).toHaveLength(3);
});

it('keeps the independent notification readable when its source is outside the loaded history page', () => {
  const unrelated = { ...runtime, id: 'another-turn', startedAt: 300 };
  const projected = projectOwnerNotifications([notice], unrelated);
  expect(projected.turns).toEqual([notice]);
  expect(projected.activeTurn).toBe(unrelated);
});

it('joins a notification at its time without moving the turn\'s own items that carry no clock', () => {
  // Antigravity's tool calls carry no clock of their own: they are no older than the prompt that asked for them.
  const turn: TranscriptTurn = { id: 'runtime', seq: 0, initiator: 'user', startedAt: 90, items: [
    { kind: 'message', id: 'input', seq: 0, role: 'user', text: 'Send it, then wait', at: 100 },
    { kind: 'mcp-tool-call', id: 'send', seq: 1, toolCallId: 'send', server: 'gugu', tool: 'message_send', status: 'done' } as unknown as TranscriptTurn['items'][number],
    { kind: 'message', id: 'later', seq: 2, role: 'assistant', text: 'Waiting', at: 400 },
  ] };
  const projected = projectOwnerNotifications([notice], turn);
  expect(projected.activeTurn!.items.map(item => item.id)).toEqual(['input', 'send', notice.items[0]!.id, 'later']);
});

it('a turn whose items all carry clocks reads as before: the notification lands by time among them', () => {
  // Codex and Claude Code stamp every item; there the order is the clock order, as a full sort by clock gave.
  const timed: TranscriptTurn = { id: 'runtime', seq: 0, initiator: 'user', startedAt: 90, items: [
    { kind: 'message', id: 'input', seq: 0, role: 'user', text: 'Send it, then wait', at: 100 },
    { kind: 'mcp-tool-call', id: 'send', seq: 1, toolCallId: 'send', server: 'gugu', tool: 'message_send', status: 'done', startedAt: 250 } as unknown as TranscriptTurn['items'][number],
    { kind: 'message', id: 'later', seq: 2, role: 'assistant', text: 'Waiting', at: 400 },
  ] };
  const projected = projectOwnerNotifications([notice], timed);
  expect(projected.activeTurn!.items.map(item => item.id)).toEqual(['input', 'send', notice.items[0]!.id, 'later']);
  const clock = (item: TranscriptTurn['items'][number]) => ('at' in item ? item.at : undefined) ?? ('startedAt' in item ? (item as { startedAt?: number }).startedAt : undefined) ?? 0;
  const sorted = [...timed.items, notice.items[0]!].sort((a, b) => clock(a) - clock(b)).map(item => item.id);
  expect(projected.activeTurn!.items.map(item => item.id)).toEqual(sorted);
});

it('matches the first eligible id or origin in display order, excluding the source turn itself', () => {
  const alias = { ...runtime, id: 'renumbered' };
  const exact = { ...runtime, id: 'origin' };
  const input: TranscriptTurn = { ...notice, id: 'source', items: [{ kind: 'message', id: 'notice', seq: 0,
    role: 'assistant', text: 'owner', ownerNotification: { requestId: 'request', requestHash: 'hash', sourceTurnId: 'origin' } }] };
  const origins = new Map([['source', 'origin'], ['renumbered', 'origin']]);
  const result = projectOwnerNotifications([input, alias], exact, origins);
  expect(result.turns.map(turn => turn.id)).toEqual(['renumbered']);
  expect(result.turns[0]?.items.at(-1)?.id).toBe(input.items[0]?.id);
  expect(result.activeTurn).toBe(exact);
});

it('keeps provider order, same-time notice order, undated inserts, and the original-request duplicate rule', () => {
  const source: TranscriptTurn = { ...runtime, items: [
    { kind: 'message', id: 'late-first', seq: 0, role: 'assistant', text: 'first', at: 400 },
    { kind: 'message', id: 'early-second', seq: 1, role: 'assistant', text: 'second', at: 100 },
    { kind: 'message', id: 'original-dedup', seq: 2, role: 'assistant', text: 'already drawn', at: 600,
      ownerNotification: { requestId: 'existing', requestHash: 'hash' } },
  ] };
  const notices: TranscriptTurn[] = [
    { id: 'first-high', requestId: 'duplicate-in-input', at: 900 },
    { id: 'no-clock', requestId: 'no-clock' },
    { id: 'second-high', requestId: 'duplicate-in-input', at: 900 },
    { id: 'between', requestId: 'between', at: 450 },
    { id: 'first-tied', requestId: 'first-tied', at: 250 },
    { id: 'second-tied', requestId: 'second-tied', at: 250 },
    { id: 'skip-existing', requestId: 'existing', at: 10 },
  ].map(({ id, requestId, at }) => ({ id: 'turn-'+id, seq: 0, initiator: 'agent', items: [
    { kind: 'message', id, seq: 0, role: 'assistant', text: id, at, ownerNotification: { requestId, requestHash: 'hash', sourceTurnId: source.id } },
  ] }));
  const items = projectOwnerNotifications(notices, source).activeTurn!.items;
  expect(items.map(item => item.id)).toEqual([
    'first-tied', 'second-tied', 'late-first', 'early-second', 'between', 'original-dedup', 'first-high', 'no-clock', 'second-high',
  ]);
  expect(items.map(item => item.seq)).toEqual(items.map((_, index) => index));
});

it('does not revisit the active turn or loaded history for each owner notification', () => {
  function counted(n: number) {
    let ids = 0, clocks = 0;
    const active: TranscriptTurn = { ...runtime, get id() { ids++; return 'runtime'; },
      items: Array.from({ length: n }, (_, i) => ({ kind: 'message', id: 'item-'+i, seq: i, role: 'assistant', text: 'synthetic', get at() { clocks++; return i; } })) };
    const input: TranscriptTurn[] = Array.from({ length: n }, (_, i) => ({
      ...notice, get id() { ids++; return 'turn-'+i; }, items: [
        { kind: 'message', id: 'notice-'+i, seq: 0, role: 'assistant', text: 'synthetic', get at() { clocks++; return n+i; },
          ownerNotification: { requestId: 'request-'+i, requestHash: 'hash', sourceTurnId: 'runtime' } },
      ],
    }));
    const result = projectOwnerNotifications(input, active);
    expect(result.activeTurn?.items).toHaveLength(2*n);
    return { ids, clocks };
  }
  const a = counted(64), b = counted(128);
  expect(a.ids).toBeGreaterThan(0);
  expect(a.clocks).toBeGreaterThan(0);
  expect(b.ids).toBeLessThanOrEqual(2 * a.ids + 8);
  expect(b.clocks).toBeLessThanOrEqual(2 * a.clocks + 8);
});
