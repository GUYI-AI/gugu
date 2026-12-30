// @vitest-environment jsdom
import { presentAgentStatus } from '@gugu/core/shared/agentStatusPresentation';
import type { SessionpageScheduleDigest } from '@gugu/session-core/session-record/contract';
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionRowShell } from './sidebar-session-row';

vi.mock('@renderer/localization/use-session-messages', () => ({
  useSessionMessages: () => ({ locale: 'en-US', translate: (key: string) => key }),
}));

type RowProps = ComponentProps<typeof SessionRowShell>;
const onOpen = vi.fn<RowProps['onOpen']>();
const nextRun: SessionpageScheduleDigest = {
  count: 1,
  nextAt: '2026-12-03T08:00:00.000Z',
  title: 'Review the notes',
  attention: null,
};
const defaultProps: RowProps = {
  sessionId: 'fixture-session',
  depth: 0,
  hasChildren: false,
  expanded: false,
  title: 'Fixture',
  harness: null,
  presentation: presentAgentStatus({ reading: { status: 'idle', detail: null } }),
  lastInteractedAt: null,
  schedule: nextRun,
  doneUnread: false,
  isActive: false,
  isCursor: false,
  isPendingArchive: false,
  quickActions: null,
  onOpen,
};

describe('session sidebar row', () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    onOpen.mockClear();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
    });
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  async function render(overrides: Partial<RowProps> = {}) {
    await act(async () => root.render(<SessionRowShell {...defaultProps} {...overrides} />));
  }

  it('shows attention before unavailable status and uses the scheduled mark when idle and readable', async () => {
    const attention = presentAgentStatus({ reading: { status: 'needs_user', detail: null } });
    await render({ statusUnavailable: true, presentation: attention });
    expect(host.querySelector('[aria-label="agentStatus.needsAction"]')).not.toBeNull();
    expect(host.querySelector('[data-status-unavailable]')).toBeNull();
    expect(host.querySelector('[data-session-schedule]')).toBeNull();

    await render({ statusUnavailable: true, presentation: null });
    expect(host.querySelector('[data-status-unavailable]')).not.toBeNull();
    expect(host.querySelector('[data-session-schedule]')).toBeNull();

    await render();
    expect(host.querySelector('[data-status-unavailable]')).toBeNull();
    expect(host.querySelector('[data-session-schedule="pending"]')).not.toBeNull();
  });

  it.each(['starting', 'resuming'] as const)('shows the host’s %s label instead of the time, schedule or folded child', async lifecycle => {
    const child = presentAgentStatus({ reading: { status: 'working', detail: 'running' } });
    const presentation = presentAgentStatus({ reading: null, lifecycle });
    const lastInteractedAt = '2026-12-17T13:56:00.000Z';
    await render({ presentation, lastInteractedAt, treeSummary: { total: 1, active: [{ count: 1, presentation: child }] } });
    const slot = host.querySelector('[data-row-hover-actions]')!;
    expect(slot.textContent).toBe(`agentStatus.${lifecycle}`);
    expect(slot.querySelector(`[aria-label="agentStatus.${lifecycle}"] svg`)).not.toBeNull();
    expect(slot.querySelector('[data-session-schedule], [data-row-running]')).toBeNull();
    await render({ presentation: presentAgentStatus({ reading: null, lifecycle: 'failed' }), lastInteractedAt });
    expect(slot.textContent).not.toContain(`agentStatus.${lifecycle}`);
    expect(slot.querySelector('[aria-label="agentStatus.error"]')).not.toBeNull();
    await render({ schedule: null, lastInteractedAt });
    expect(slot.textContent).not.toBe('');
    expect(slot.querySelector('[aria-label="agentStatus.error"]')).toBeNull();
  });

  it('draws the offline mark where the error mark sits, in place of the time; idle draws none', async () => {
    const offline = presentAgentStatus({ reading: { status: 'idle', detail: null }, reachability: 'offline' });
    expect(offline.tone).toBe('offline');
    await render({ presentation: offline, schedule: null, lastInteractedAt: '2026-12-17T13:56:00.000Z' });
    const mark = host.querySelector('[aria-label="agentStatus.offline"]');
    expect(mark).not.toBeNull();

    await render({ presentation: presentAgentStatus({ reading: { status: 'error', detail: null } }), schedule: null, lastInteractedAt: '2026-12-17T13:56:00.000Z' });
    const error = host.querySelector('[aria-label="agentStatus.error"]');
    expect(error).not.toBeNull();
    // Same cell: the error and offline marks are drawn by one branch, in the same box.
    expect(error!.parentElement!.className).toBe(mark!.parentElement!.className);

    await render({ schedule: null, lastInteractedAt: '2026-12-17T13:56:00.000Z' });
    expect(host.querySelector('[aria-label^="agentStatus."]')).toBeNull();
  });

  it('draws the running mark on an idle row only for running sub-agents it folds away', async () => {
    const running = presentAgentStatus({ reading: { status: 'working', detail: 'running' } });
    const treeSummary = { total: 3, active: [{ count: 2, presentation: running }] };
    await render({ hasChildren: true, schedule: null, treeSummary });
    expect(host.querySelector('[data-row-running="2"] [aria-label="agentStatus.running"]')).not.toBeNull();

    // Unfolded, each sub-agent's row carries its own mark: the idle row does not count as one more running agent.
    await render({ hasChildren: true, schedule: null, treeSummary, expanded: true });
    expect(host.querySelector('[aria-label="agentStatus.running"]')).toBeNull();

    await render({ hasChildren: true, schedule: null, treeSummary, expanded: true, presentation: running });
    expect(host.querySelector('[aria-label="agentStatus.running"]')).not.toBeNull();
    expect(host.querySelector('[data-row-running]')).toBeNull();
  });

  it('keeps ordinary and modifier clicks distinct from keyboard navigation', async () => {
    await render();
    const row = host.querySelector('[role="treeitem"]');
    if (!row) throw new Error('Missing session row');

    await act(async () => {
      row.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      row.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
      row.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }));
      row.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown' }));
      row.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }));
    });
    expect(onOpen.mock.calls).toEqual([[{ beside: false }], [{ beside: true }], [{ beside: true }], []]);
  });
});
