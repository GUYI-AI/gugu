// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** What a run says on its own row: when, how it was started, how it ended and why it did not end well. */
const io = vi.hoisted(() => ({ runs: [] as unknown[] }));
vi.mock('../use-automations', () => ({
  useAutomationRunsPaginated: () => ({ state: 'value', value: io.runs, error: null }),
  useAutomationRunCounts: () => ({ state: 'unknown' }),
  useRetryAutomationRuns: () => vi.fn(),
}));
vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ locale: 'en-US', translate: (key: string) => key }) }));
vi.mock('../automation-run-format', () => ({ formatRunError: () => 'folder is gone', formatRunTriggerKindLabel: () => 'by schedule' }));
vi.mock('@renderer/features/sessions/stores/session-selectors', () => ({
  getRegisteredSessionData: () => undefined, getSessionPageStore: () => undefined, sessionAgentStatus: () => null, sessionAgentStatusDetail: () => null,
}));
vi.mock('@/lib/guguLinks', () => ({ followLink: vi.fn() }));
vi.mock('@renderer/lib/ui/absolute-time', () => ({ AbsoluteTime: ({ value }: { value: number }) => <time>{value}</time> }));
vi.mock('./SessionDataLine', () => ({ SessionDataLine: () => null }));

import { AutomationRunRow } from './AutomationRunRow';
import { RunHistory } from './RunHistory';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const run = (over: object) => ({ id: 'r', startedAt: 1, finishedAt: 2, status: 'done', triggerKind: 'cron', error: null, sessionId: null, generatedSessionName: 'Brave otter', ...over }) as never;
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  container = document.createElement('div');
  root = createRoot(container);
});
afterEach(() => act(() => root.unmount()));

describe('AutomationRunRow', () => {
  it('a run sent back to its agent does not repeat the agent on every row; one that made a task names it', () => {
    act(() => root.render(<AutomationRunRow run={run({})} projectId="p" deliveredTo="s-1" deliveredToName="小满" />));
    expect(container.textContent).not.toContain('小满');
    expect(container.querySelector('[role="button"]')?.getAttribute('aria-label')).toBe('automations.openTask');
    act(() => root.render(<AutomationRunRow run={run({})} projectId="p" />));
    expect(container.textContent).toContain('Brave otter');
  });

  it.each(['failed', 'skipped'])('a %s run says why on the row', (status) => {
    act(() => root.render(<AutomationRunRow run={run({ status, error: { code: 'x' } })} projectId="p" deliveredTo="s-1" />));
    expect(container.textContent).toContain('folder is gone');
  });
});

describe('RunHistory — pages', () => {
  const runs = (count: number) => Array.from({ length: count }, (_, i) => run({ id: `r-${i}` }));

  it('no page buttons while everything is on one page', () => {
    io.runs = runs(3);
    act(() => root.render(<RunHistory automation={{ id: 'a', projectId: 'p' } as never} />));
    expect(container.textContent).not.toContain('automations.nextPage');
  });

  it('with more, the buttons are said in the page language', () => {
    io.runs = runs(200);
    act(() => root.render(<RunHistory automation={{ id: 'a', projectId: 'p' } as never} />));
    expect(container.textContent).toContain('automations.previousPage');
    expect(container.textContent).toContain('automations.nextPage');
    expect(container.textContent).not.toMatch(/Previous(?!Page)|Next(?!Page)/);
  });
});
