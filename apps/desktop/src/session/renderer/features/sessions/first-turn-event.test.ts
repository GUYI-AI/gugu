import { beforeEach, expect, it, vi } from 'vitest';
import { awaitFirstTurn } from './first-turn-event';

const bus = vi.hoisted(() => ({ hear: new Map<string, (notice: unknown) => void>(), report: vi.fn() }));
vi.mock('@renderer/lib/ipc', () => ({ events: { on: (event: { name: string }, cb: (notice: unknown) => void) => {
  bus.hear.set(event.name, cb);
  return () => { bus.hear.delete(event.name); };
} } }));

const ended = (sessionId: string) => bus.hear.get('session:turn-settled')?.({ sessionId, referenceId: 'r', status: 'persisted', summary: { result: 'completed', first_reply_ms: 5 } });
const life = (sessionId: string, failure: { at: string | null; message: string } | null, kind = failure ? 'failed' : 'starting') => bus.hear.get('session:life-view')?.({ sessionId, kind, failure });
const told = () => bus.report.mock.calls.map(([event]) => event);
beforeEach(() => bus.report.mockClear());

it('tells only the first ended turn of a session created here, then stops listening', () => {
  awaitFirstTurn('s1', bus.report);
  ended('other');
  ended('s1');
  ended('s1');
  expect(told()).toEqual([{ event: 'agent_first_turn', result: 'completed', first_reply_ms: 5 }]);
  expect(bus.hear.size).toBe(0);
});

it('still follows the newest session after many that never ended here', () => {
  for (let i = 0; i < 60; i += 1) awaitFirstTurn(`s${i}`, bus.report);
  ended('s0');
  expect(bus.report).not.toHaveBeenCalled();
  ended('s59');
  expect(bus.report).toHaveBeenCalledTimes(1);
});

it('tells the first start that failed once, and the first turn after it recovered', () => {
  const refused = { at: 'platform', message: 'gugu-models:service-unavailable' };
  awaitFirstTurn('failing', bus.report);
  life('other', refused);
  life('failing', null);
  life('failing', refused);
  life('failing', refused);
  life('failing', null);
  life('failing', { at: 'channel', message: 'connect ECONNREFUSED 10.0.0.1:443' });
  ended('failing');
  life('failing', refused);
  expect(told()).toEqual([
    { event: 'agent_start_failed', reason: 'service-unavailable' },
    { event: 'agent_first_turn', result: 'completed', first_reply_ms: 5 },
  ]);
});

it.each([
  ['gugu-models:membership-required', 'membership-required'],
  ['HTTP 401 from https://models.example.test/v1', 'authentication'],
  ['connect ECONNREFUSED 10.0.0.1:443', 'network'],
  ['ENOENT: no such file or directory, open \'/Users/someone/private.txt\'', 'generic'],
])('names why a start failed by its category, never its words: %s', (message, reason) => {
  const id = `why ${reason}`;
  awaitFirstTurn(id, bus.report);
  life(id, { at: 'channel', message });
  ended(id);
  expect(told()[0]).toEqual({ event: 'agent_start_failed', reason });
});

it('takes a start that became ready for settled: what fails later is not a start that failed', () => {
  const refused = { at: 'channel', message: 'gugu-models:service-unavailable' };
  awaitFirstTurn('terminal', bus.report);
  life('terminal', null);
  life('terminal', null, 'ready');
  life('terminal', refused);
  awaitFirstTurn('faulted', bus.report);
  life('faulted', { at: null, message: 'signed out' }, 'ready');
  life('faulted', refused);
  expect(told()).toEqual([]);
  ended('terminal');
  ended('faulted');
});

it('does not take a sign-out for a start that failed', () => {
  awaitFirstTurn('left', bus.report);
  life('left', { at: null, message: 'signed out' });
  expect(told()).toEqual([]);
  ended('left');
});

it('reports a later failure only after success, with fixed categories', () => {
  const fail = (sessionId: string) => bus.hear.get('session:turn-settled')?.({ sessionId, summary: { result: 'failed', reason: 'private' } });
  awaitFirstTurn('done', bus.report, 'private');
  ended('done');
  fail('unknown');
  fail('done');
  expect(told()).toEqual([
    { event: 'agent_first_turn', result: 'completed', first_reply_ms: 5 },
    { event: 'agent_later_failed', engine: 'other', reason: 'generic' },
  ]);
});
