import { beforeEach, expect, it, vi } from 'vitest';
import { awaitFirstTurn } from './first-turn-event';

const bus = vi.hoisted(() => ({ hear: null as ((receipt: unknown) => void) | null, report: vi.fn() }));
vi.mock('@renderer/lib/ipc', () => ({ events: { on: (_event: unknown, cb: (receipt: unknown) => void) => { bus.hear = cb; return () => { bus.hear = null; }; } } }));
vi.mock('@/lib/diagnostics/productEvents', () => ({ reportProductEvent: bus.report }));

const ended = (sessionId: string) => bus.hear?.({ sessionId, referenceId: 'r', status: 'persisted', summary: { result: 'completed', first_reply_ms: 5 } });
beforeEach(() => bus.report.mockClear());

it('tells only the first ended turn of a session created here, then stops listening', () => {
  awaitFirstTurn('s1');
  ended('other');
  ended('s1');
  ended('s1');
  expect(bus.report.mock.calls).toEqual([[{ event: 'agent_first_turn', result: 'completed', first_reply_ms: 5 }]]);
  expect(bus.hear).toBeNull();
});

it('still follows the newest session after many that never ended here', () => {
  for (let i = 0; i < 60; i += 1) awaitFirstTurn(`s${i}`);
  ended('s0');
  expect(bus.report).not.toHaveBeenCalled();
  ended('s59');
  expect(bus.report).toHaveBeenCalledTimes(1);
});
