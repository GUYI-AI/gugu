import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { contact, contactWithProfile, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import { AgentSettingsModal } from '@/components/agentsettings/AgentSettingsModal';
import { AgentModelPicker } from '@/components/agentsettings/AgentModelPicker';
import { Sheet } from '@/components/ui/Sheet';
import { i18n } from '@/i18n';
import '@/i18n/registerMainCatalog';
import '@/i18n/registerAgentsCatalog';
import '@/i18n/registerMessagingCatalog';
import '@/i18n/registerSettingsCatalog';
import '@/styles/tokens.css';
// Modules here read the store through app-state-ref, which app-state binds when it loads; this test loaded app-state
// only through remote-hosts-store, so load it here as before.
import '@renderer/lib/stores/app-state';

const fixture = vi.hoisted(() => ({
  assistant: { id: 'assistant-layer', display_name: 'Layer assistant', avatar: null, type: 'agent' as const, owner_user_id: 'owner-layer' },
}));
// Only external identity/presence/device reads are fixtures. Both dialogs, their
// portals, styles and the look/model panes are the actual product components.
vi.mock('@/lib/retiredAssistant', async (original) => ({
  ...await original<object>(),
  useRetiredAssistantContact: () => ({ contact: fixture.assistant, reading: { state: 'value', value: { agentId: fixture.assistant.id, provisionDeviceId: null }, stale: false, error: null } }),
  useRetiredAssistant: () => ({ state: 'value', value: { agentId: fixture.assistant.id, provisionDeviceId: null }, stale: false, error: null }),
}));
vi.mock('@/lib/agentScheduledTasks', async (original) => {
  const actual = await original<typeof import('@/lib/agentScheduledTasks')>();
  return { ...actual, agentScheduledTaskService: { ...actual.agentScheduledTaskService, list: async () => [] } };
});
vi.mock('@/hooks/useAgentDisplayStatus', () => import('../../../../../../../tests/support/agentDisplayStatusTestDouble'));
vi.mock('@/session/renderer/lib/ipc', async (original) => ({ ...await original<object>(), invokeOnMachine: async () => ({ ok: true }) }));

let harness: ReturnType<typeof createReactHarness>;
let previousTheme: string | undefined;
beforeEach(async () => {
  await page.viewport(1600, 1000);
  await i18n.changeLanguage('en');
  previousTheme = document.documentElement.dataset.theme;
  document.documentElement.dataset.theme = 'light';
  harness = createReactHarness();
});
afterEach(() => {
  harness.cleanup();
  if (previousTheme) document.documentElement.dataset.theme = previousTheme;
  else delete document.documentElement.dataset.theme;
});

async function dialog() {
  await until('the real agent settings dialog has its desktop layout', () => {
    const node = document.querySelector<HTMLElement>('[data-testid="agent-settings-modal"]');
    return !!node && node.getBoundingClientRect().width >= 879 && !node.hasAttribute('data-starting-style');
  });
  return document.querySelector<HTMLElement>('[data-testid="agent-settings-modal"]')!;
}

it('keeps the default agent dialog outside Settings at the ordinary modal layer', async () => {
  await renderWithAppProviders(harness, <AgentSettingsModal agent={contact(fixture.assistant)} initialTab="profile" onClose={vi.fn()} />, {
    auth: { id: 'owner-layer' }, contacts: {},
  });
  const modal = await dialog();
  expect(getComputedStyle(modal.closest('.gg-sheet-viewport')!).zIndex).toBe('2000');
});

it.each(['profile', 'aimodel'] as const)('one desktop Escape closes %s settings', async (initialTab) => {
  const close = vi.fn();
  await renderWithAppProviders(harness, <AgentSettingsModal agent={contact(fixture.assistant)} initialTab={initialTab} onClose={close} />, {
    auth: { id: 'owner-layer' }, contacts: { contacts: [contact(fixture.assistant)] },
  });
  await dialog();
  await userEvent.keyboard('{Escape}');
  expect(close).toHaveBeenCalledOnce();
});

it.each([2000, 5100])('the real model menu can be hit and selected above Sheet %i', async (zIndex) => {
  const select = vi.fn();
  await renderWithAppProviders(harness, <Sheet zIndex={zIndex} onClose={vi.fn()} ariaLabel="Model settings">
    <AgentModelPicker items={[{ id: 'first', name: 'First model' }, { id: 'second', name: 'Second model' }]}
      value="first" disabled={false} onChange={select} />
  </Sheet>, { auth: { id: 'owner-layer' }, contacts: {} });
  // While the Sheet's pop-in still applies a transform (even a near-identity one at the end of the spring), its
  // content is the containing block of the menu's fixed layer: a menu opened then is sized and clipped to the
  // content. Playwright's stability check can click in that tail; a person meets the menu after the Sheet opened.
  await until('the Sheet has finished opening', () => document.querySelector('.gg-sheet-content')?.getAnimations().length === 0);
  await userEvent.click(page.getByTestId('composer-model-trigger'));
  await until('the real model menu opens', () => !!document.querySelector('[data-slot="combobox-content"]'));
  const popup = document.querySelector<HTMLElement>('[data-slot="combobox-content"]')!;
  const box = popup.getBoundingClientRect();
  expect(popup.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))).toBe(true);
  expect(getComputedStyle(popup.parentElement!).zIndex).toBe(String(zIndex + 1));
  expect(popup.closest('.emlight, .emdark'), 'its colors only exist under the session theme').not.toBeNull();
  await userEvent.click(page.getByRole('option', { name: 'Second model', exact: true }));
  expect(select).toHaveBeenCalledWith('second');
});


it('shows the F48 owner menu and F49 empty schedule with its add and back actions', async () => {
  await page.viewport(348, 694);
  await i18n.changeLanguage('zh-CN');
  const agent = contactWithProfile({ ...fixture.assistant, display_name: '交互设计验收' });
  await renderWithAppProviders(harness, <AgentSettingsModal agent={agent} onClose={vi.fn()} />, {
    auth: { id: 'owner-layer' }, contacts: { contacts: [agent] },
  });
  const nav = page.getByTestId('phone-agent-settings-menu');
  await expect.element(nav).toBeVisible();
  const frame = page.getByTestId('agent-settings-modal');
  await until('the mobile modal opens on its frame rather than the Back control', () => document.activeElement === frame.element());
  // The rows are measured where the person meets them: while the Sheet slides in, each box is mapped through a
  // fractional translate and a 48px row reads as 47.99997.
  await until('the Sheet has finished opening', () => frame.element().getAnimations().length === 0);
  const rows = Array.from(nav.element().querySelectorAll('button'));
  expect(rows.map(row => row.textContent?.trim())).toEqual([
    i18n.t('settings.nav.profile', { ns: 'agents' }),
    i18n.t('settings.nav.instructions', { ns: 'agents' }),
    i18n.t('settings.nav.share', { ns: 'agents' }),
    i18n.t('settings.nav.tasks', { ns: 'agents' }),
    i18n.t('settings.nav.aiModel', { ns: 'agents' }),
    i18n.t('group.webhooks.title', { ns: 'messaging' }),
  ]);
  for (const row of rows) {
    expect(row.querySelector('svg')).not.toBeNull();
    expect([getComputedStyle(row).fontSize, getComputedStyle(row).lineHeight]).toEqual(['15px', '20px']);
    expect(row.getBoundingClientRect().height).toBeGreaterThanOrEqual(48);
  }
  expect(getComputedStyle(nav.element()).paddingInlineStart).toBe('20px');
  const capture = async (id: string) => {
    if (!import.meta.env.VITE_PHONE_2694_D_CAPTURE) return;
    await document.fonts.ready;
    expect([window.innerWidth, window.innerHeight]).toEqual([348, 694])
    await page.screenshot({ path: `__screenshots__/phone-2694-D/${id}.png`, animations: 'disabled' });
  };
  await capture('F48');
  await userEvent.keyboard('{Tab}');
  expect(frame.element().querySelector('button')).toBe(document.activeElement);
  await page.getByRole('button', { name: i18n.t('settings.nav.tasks', { ns: 'agents' }) }).click();
  const empty = page.getByText(i18n.t('settings.tasks.empty', { ns: 'agents' }));
  await expect.element(empty).toBeVisible();
  const add = page.getByTestId('agent-task-add').element();
  expect(getComputedStyle(add).fontSize).toBe('15px');
  expect(getComputedStyle(add).paddingInlineStart).toBe('0px');
  expect(add.getBoundingClientRect().left).toBeCloseTo(20, 0);
  expect(getComputedStyle(empty.element()).lineHeight).toBe('16px');
  await capture('F49');
  await page.getByTestId('agent-task-add').click();
  await expect.element(page.getByTestId('agent-task-prompt')).toBeVisible();
  await page.getByRole('button', { name: i18n.t('settings.back', { ns: 'agents' }) }).click();
  await expect.element(nav).toBeVisible();
});
