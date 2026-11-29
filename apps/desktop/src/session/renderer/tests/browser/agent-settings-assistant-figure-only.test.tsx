import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { contact, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import { clearAgentDisplayStatusOverrides, setAgentDisplayStatusOverride } from '../../../../../../../tests/support/agentDisplayStatusTestDouble';
import { AgentSettingsModal } from '@/components/agentsettings/AgentSettingsModal';
import type { AgentSettingsTab } from '@/components/agentsettings/types';
import { i18n } from '@/i18n';
import '@/i18n/registerAgentsCatalog';
import '@/i18n/registerMessagingCatalog';
import '@/styles/tokens.css';

const fixture = vi.hoisted(() => ({
  assistant: { id: 'assistant-figure', display_name: 'Figure assistant', avatar: null, type: 'agent' as const, owner_user_id: 'owner-figure', agent_type: 'codex' as const },
  other: { id: 'other-agent', display_name: 'Other agent', avatar: null, type: 'agent' as const, owner_user_id: 'owner-figure', agent_type: 'codex' as const },
}));
// Only identity / presence / scheduled-task reads are fixtures; the dialog, its panes and styles are the product's.
vi.mock('@/lib/avatarIdentity', async (original) => ({
  ...await original<object>(), useIsAssistantAvatar: (id: string) => id === fixture.assistant.id,
}));
vi.mock('@/hooks/useAgentDisplayStatus', () => import('../../../../../../../tests/support/agentDisplayStatusTestDouble'));
vi.mock('@/lib/agentScheduledTasks', () => ({ agentScheduledTaskService: { list: async () => [] } }));

let harness: ReturnType<typeof createReactHarness>;
beforeEach(async () => {
  await page.viewport(1400, 900);
  await i18n.changeLanguage('zh-CN');
  harness = createReactHarness();
});
afterEach(() => {
  harness.cleanup();
  clearAgentDisplayStatusOverrides();
});

async function open(agent: typeof fixture.assistant, initialTab?: AgentSettingsTab) {
  await renderWithAppProviders(harness, <AgentSettingsModal agent={contact(agent)} initialTab={initialTab} onClose={vi.fn()} />, {
    auth: { id: 'owner-figure' }, contacts: { contacts: [contact(fixture.assistant), contact(fixture.other)] },
  });
  await until('the agent dialog is open', () => !!document.querySelector('[data-testid="agent-settings-modal"]'));
  return document.querySelector<HTMLElement>('[data-testid="agent-settings-modal"]')!;
}

const navLabels = (modal: HTMLElement) => [...modal.querySelectorAll('.gg-as-rail button')].map((button) => button.textContent?.trim());

// owner 11-12: the personal assistant's dialog is its figure alone, whichever page an entry asked for.
it.each([undefined, 'profile', 'look', 'share-act', 'tasks', 'aimodel', 'webhooks'] as const)('the assistant opened at %s shows only the figure workshop, no rail', async (initialTab) => {
  const modal = await open(fixture.assistant, initialTab);
  await until('the figure workshop is drawn', () => !!modal.querySelector('[data-testid="agent-settings-figure-only"]'));
  expect(modal.querySelector('.gg-as-rail')).toBeNull();
  expect(modal.querySelector('.gg-as-body')?.getAttribute('data-active-tab')).toBe('look');
  expect(modal.querySelector('[data-testid="agent-profile-content"]')).toBeNull();
  expect(modal.querySelectorAll('.gg-as-pane')).toHaveLength(1);
});

it('on a phone the assistant opens straight on the figure; the top-left arrow closes it', async () => {
  await page.viewport(390, 844);
  const close = vi.fn();
  await renderWithAppProviders(harness, <AgentSettingsModal agent={contact(fixture.assistant)} initialTab="tasks" onClose={close} />, {
    auth: { id: 'owner-figure' }, contacts: { contacts: [contact(fixture.assistant)] },
  });
  await until('the figure workshop is drawn', () => !!document.querySelector('[data-testid="agent-settings-figure-only"]'));
  const body = document.querySelector<HTMLElement>('.gg-as-body')!;
  expect(getComputedStyle(body).display).not.toBe('none');
  expect(document.querySelector('.gg-as-rail')).toBeNull();
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  expect(close).toHaveBeenCalledOnce();
});

it('an owned agent has its settings rail including webhooks', async () => {
  const modal = await open(fixture.other, 'aimodel');
  expect(navLabels(modal)).toEqual(['资料', '分享', '定时任务', 'AI 模型', 'Webhook']);
  expect(modal.querySelector('.gg-as-body')?.getAttribute('data-active-tab')).toBe('aimodel');
  expect(modal.querySelector('[data-testid="agent-settings-figure-only"]')).toBeNull();
});

it('hides webhook management when the signed-in account does not own the agent', async () => {
  const agent = contact({ ...fixture.other, owner_user_id: 'another-owner' });
  await renderWithAppProviders(harness, <AgentSettingsModal agent={agent} initialTab="webhooks" />, {
    auth: { id: 'owner-figure' }, contacts: { contacts: [agent] },
  });
  const modal = page.getByTestId('agent-settings-modal');
  await expect.element(modal).toBeVisible();
  expect(document.querySelector('[data-testid="agent-settings-webhooks"]')).toBeNull();
  expect(document.querySelector('.gg-as-body')?.getAttribute('data-active-tab')).toBe('profile');
});

// The mark beside 「状态 · 本机 · 引擎」 is the avatar corner's (AgentContactStatusMark, owner 11-24): the running glyph turning or
// held still, the needs-you triangle, the error and offline circles; idle, starting and pending draw no mark — never a dot.
const markOf = (status: HTMLElement) =>
  status.querySelector('[data-agent-mark]')?.getAttribute('data-agent-mark')
  ?? (status.querySelector('[data-agent-status-glyph="parked"]') ? 'parked' : status.querySelector('.gg-running-glyph') ? 'running' : null);

it.each([
  ['error', 'error'],
  ['needs_user', 'warn'],
  ['working', 'running'],
  ['parked', 'parked'],
  ['offline', 'offline'],
  ['idle', null],
  ['starting', null],
  ['pending', null],
] as const)('the header mark for %s is the avatar corner\'s mark', async (status, mark) => {
  for (const agent of [fixture.assistant, fixture.other]) {
    setAgentDisplayStatusOverride(agent.id, status);
    const modal = await open(agent);
    const shown = modal.querySelector<HTMLElement>('[data-testid="agent-settings-header-status"]')!;
    expect(markOf(shown)).toBe(mark);
    expect(getComputedStyle(shown, '::before').content).toBe('none');
    harness.cleanup();
    harness = createReactHarness();
  }
});
