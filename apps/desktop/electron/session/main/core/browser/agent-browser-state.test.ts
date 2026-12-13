import { beforeEach, expect, it, vi } from 'vitest';

const emitted = vi.hoisted(() => [] as unknown[]);
vi.mock('@main/lib/events', () => ({ events: { emit: (_channel: unknown, payload: unknown) => emitted.push(payload) } }));
const { agentBrowserStateOf, setAgentBrowserState } = await import('./agent-browser-state');

beforeEach(() => { emitted.length = 0; });

it('reports a lent page, its running commands and its release, each change once', () => {
  expect(agentBrowserStateOf('p1')).toBe('idle');
  setAgentBrowserState('p1', 'lent');
  setAgentBrowserState('p1', 'driving');
  setAgentBrowserState('p1', 'driving');
  setAgentBrowserState('p1', 'lent');
  expect(agentBrowserStateOf('p1')).toBe('lent');
  setAgentBrowserState('p1', 'idle');
  setAgentBrowserState('p1', 'idle');
  expect(agentBrowserStateOf('p1')).toBe('idle');
  expect(emitted).toEqual([
    { browserId: 'p1', state: 'lent' }, { browserId: 'p1', state: 'driving' },
    { browserId: 'p1', state: 'lent' }, { browserId: 'p1', state: 'idle' },
  ]);
});
