// @vitest-environment jsdom
import React, { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const actions = vi.hoisted(() => ({
  runAutomation: vi.fn(async (_id: string) => {}),
  deleteAutomation: vi.fn(async (_id: string) => {}),
  refresh: vi.fn(async (_machine: string | null) => {}),
  toast: vi.fn(),
}));

vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ locale: 'en-US', translate: (key: string) => key }) }));
vi.mock('@renderer/lib/layout/navigation-provider', () => ({ useNavigate: () => ({ navigate: vi.fn() }) }));
vi.mock('react-i18next', async (original) => ({ ...(await original<object>()), useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@renderer/lib/ipc', () => ({
  rpcOn: () => ({ automations: { runAutomation: actions.runAutomation, deleteAutomation: actions.deleteAutomation } }),
}));
vi.mock('@renderer/features/automations/automation-replicas', () => ({ sessionSchedules: { refresh: actions.refresh } }));
vi.mock('@renderer/lib/hooks/use-toast', () => ({ toast: actions.toast }));
vi.mock('@renderer/lib/ui/popover', async () => {
  const { createElement } = await import('react');
  return {
    Popover: ({ children }: { children: ReactNode }) => children,
    PopoverTrigger: (props: React.ComponentProps<'button'>) => createElement('button', props),
    PopoverContent: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  };
});

const { scheduleSlotShown, SessionScheduleSlot } = await import('./session-schedule-chip');
import type { SessionSchedule } from '@shared/core/automations/session-schedule';

// Most tasks have no schedule: while the machine has not answered, the composer keeps its place (❌ a band and a lift
// drawn for the placeholder, then withdrawn when the answer is "none").
describe('the schedule slot', () => {
  it('stays free while not known and when there is none; taken by schedules or by a failure', () => {
    expect(scheduleSlotShown({ state: 'unknown' })).toBe(false);
    expect(scheduleSlotShown({ state: 'value', value: [], stale: false, error: null })).toBe(false);
    expect(scheduleSlotShown({ state: 'value', value: [{ id: 's' } as SessionSchedule], stale: false, error: null })).toBe(true);
    expect(scheduleSlotShown({ state: 'error', error: new Error('offline') })).toBe(true);
    expect(scheduleSlotShown({ state: 'value', value: [], stale: false, error: new Error('offline') })).toBe(true);
  });

  it('read before, a re-read that fails: the chip stays and the failure is said beside it', async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const schedule = { id: 's', title: 'Check the build', trigger: { type: 'once', at: '2026-11-17T00:00:00Z' }, nextRunAt: null, lastRun: null } as unknown as SessionSchedule;
    await act(async () => root.render(React.createElement(SessionScheduleSlot, { machine: null, reading: { state: 'value', value: [schedule], stale: false, error: new Error('offline') } })));
    expect(host.querySelector('[data-testid="session-schedule-chip"]')?.textContent).toContain('Check the build');
    expect(host.querySelector('[data-refresh-failed]')).not.toBeNull();
    act(() => root.unmount());
    host.remove();
  });
});

describe('actions on the schedule row', () => {
  const schedule: SessionSchedule = {
    id: 's', sessionId: 'session-1', title: 'Check the build', prompt: 'Check the build report',
    trigger: { expr: '0 12 * * *', tz: 'UTC' }, enabled: true,
    nextRunAt: Date.UTC(2099, 0, 1), lastRun: null,
  };
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  async function mount(item: SessionSchedule) {
    await act(async () => root.render(React.createElement(SessionScheduleSlot, {
      machine: 'remote-machine',
      reading: { state: 'value', value: [item], stale: false, error: null },
    })));
  }

  async function clickAction(label: string) {
    const row = host.querySelector('[data-session-schedule-item="s"]');
    const button = [...(row?.querySelectorAll('button') ?? [])].find(node => node.textContent === label);
    expect(button).toBeDefined();
    await act(async () => button!.click());
  }

  it('can keep a pending schedule or confirm its cancellation', async () => {
    await mount(schedule);
    const cancel = host.querySelector<HTMLButtonElement>('[data-testid="session-schedule-cancel"]')!;
    const confirm = () => host.querySelector('[data-testid="session-schedule-cancel-confirm"]');
    await act(async () => cancel.click());
    expect(confirm()).not.toBeNull();
    await clickAction('sessionSchedule.keep');
    expect(confirm()).toBeNull();
    expect(actions.deleteAutomation).not.toHaveBeenCalled();

    await act(async () => cancel.click());
    await clickAction('sessionSchedule.cancel');
    expect(actions.deleteAutomation).toHaveBeenCalledWith('s');
    expect(actions.toast).toHaveBeenCalledWith({ title: 'sessionSchedule.cancelled' });
    expect(actions.refresh).toHaveBeenCalledWith('remote-machine');
    expect(confirm()).toBeNull();
  });

  it('offers catch-up and immediate dismissal for a missed one-time schedule', async () => {
    await mount({
      ...schedule, enabled: false, nextRunAt: null, trigger: { expr: '', at: 1 },
      lastRun: { status: 'skipped', at: 1, error: { step: 'deliver', code: 'deadline_exceeded' } },
    });
    expect(host.querySelector('[data-testid="session-schedule-edit"]')).toBeNull();
    expect(host.querySelector('[data-testid="session-schedule-cancel"]')).toBeNull();
    await clickAction('sessionSchedule.catchUp');
    expect(actions.runAutomation).toHaveBeenCalledWith('s');
    expect(actions.deleteAutomation).not.toHaveBeenCalled();
    await clickAction('sessionSchedule.dismiss');
    expect(actions.deleteAutomation).toHaveBeenCalledWith('s');
    expect(actions.refresh).toHaveBeenCalledTimes(2);
    expect(actions.toast).not.toHaveBeenCalled();
  });

  it('keeps retry available and reports a rejected action without refreshing', async () => {
    actions.runAutomation.mockRejectedValueOnce(new Error('cron_invalid'));
    await mount({ ...schedule, lastRun: { status: 'failed', at: 1, error: null } });
    await clickAction('sessionSchedule.retry');
    expect(actions.toast).toHaveBeenCalledWith(expect.objectContaining({
      title: 'sessionSchedule.ruleInvalid', variant: 'destructive',
    }));
    expect(actions.refresh).not.toHaveBeenCalled();
    await clickAction('sessionSchedule.retry');
    expect(actions.runAutomation).toHaveBeenCalledTimes(2);
    expect(actions.refresh).toHaveBeenCalledOnce();
  });
});
