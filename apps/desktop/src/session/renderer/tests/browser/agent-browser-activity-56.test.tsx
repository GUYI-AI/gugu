import { act } from 'react';
import { observer } from 'mobx-react-lite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';

const mocks = vi.hoisted(() => ({
  agentState: vi.fn(),
  handlers: new Set<(payload: { browserId: string; state: string }) => void>(),
}));
vi.mock('@renderer/lib/ipc', () => ({
  events: { on: (_channel: unknown, handler: (payload: { browserId: string; state: string }) => void) => {
    mocks.handlers.add(handler);
    return () => mocks.handlers.delete(handler);
  } },
  rpc: { browser: { agentState: mocks.agentState } },
}));
vi.mock('@renderer/utils/logger', () => ({ log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
const { agentBrowserState, useAgentBrowserStateSync, syncAgentBrowserState } = await import('@renderer/features/browser/agent-browser-state');
const Probe = observer(function Probe({ browserId, active }: { browserId: string; active: boolean }) {
  useAgentBrowserStateSync(browserId, active, window);
  return <output>{agentBrowserState(browserId)}</output>;
});
const emit = (browserId: string, state: string) => act(async () => mocks.handlers.forEach(handler => handler({ browserId, state })));
let harness: ReturnType<typeof createReactHarness>;
beforeEach(() => { vi.clearAllMocks(); harness = createReactHarness(); });
afterEach(() => harness.cleanup());

it('queries current activity when the driving event happened before the renderer mounted', async () => {
  mocks.agentState.mockResolvedValue({ state: 'driving' });
  await harness.render(<Probe browserId="late-activity" active />);
  await vi.waitFor(() => expect(harness.container.textContent).toBe('driving'));
});

it('does not overwrite a newer idle event with a stale activity query', async () => {
  let answer!: (value: { state: string }) => void;
  mocks.agentState.mockReturnValue(new Promise(resolve => answer = resolve));
  await harness.render(<Probe browserId="activity-race" active />);
  await emit('activity-race', 'idle');
  await act(async () => answer({ state: 'driving' }));
  expect(harness.container.textContent).toBe('idle');
});

it('ignores older activity queries when replies arrive out of order', async () => {
  const answers: Array<(value: { state: string }) => void> = [];
  mocks.agentState.mockImplementation(() => new Promise(resolve => answers.push(resolve)));
  await harness.render(<Probe browserId="activity-query-order" active />);
  const newer = syncAgentBrowserState('activity-query-order');
  await act(async () => { answers[1]({ state: 'idle' }); await newer; });
  await act(async () => answers[0]({ state: 'driving' }));
  expect(harness.container.textContent).toBe('idle');
});

it('refreshes activity when a hidden pane becomes visible and when its window regains focus', async () => {
  mocks.agentState.mockResolvedValue({ state: 'driving' });
  await harness.render(<Probe browserId="activity-visible" active={false} />);
  expect(mocks.agentState).not.toHaveBeenCalled();
  await harness.render(<Probe browserId="activity-visible" active />);
  await vi.waitFor(() => expect(harness.container.textContent).toBe('driving'));
  mocks.agentState.mockResolvedValue({ state: 'idle' });
  await act(async () => void window.dispatchEvent(new Event('focus')));
  await vi.waitFor(() => expect(harness.container.textContent).toBe('idle'));
});

