import { act } from 'react';
import { GroupWebhookDetail, GroupWebhookList } from '@/components/chat/GroupWebhookPages';
import type { GroupWebhook } from '@/lib/groups/groupWebhooks';
import type { GroupWebhooksState } from '@/components/chat/useGroupWebhooks';
import { clickElement, createReactHarness, typeInto } from '../../../../../../../tests/support/testHarness';
import { expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { i18n } from '@/i18n';
import '@/i18n/registerMessagingCatalog';
import '@/styles/tokens.css';
import '@renderer/index.css';

vi.mock('@gugu/core/cloud/config', async original => ({
  ...await original<object>(), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'fixture',
}));

const hook: GroupWebhook = {
  chatId: 'fixture-group', createdBy: null, id: 'fixture', token: 'ggwh_synthetic_fixture', name: 'Fixture', targetUserIds: [],
  createdAt: '2026-01-01T00:00:00.000Z', createdByName: null, disabledAt: null, lastUsedAt: null,
};

it.each([164, 390, 1200])('keeps Copy before Reset below the full URL in a %i px panel', async (width) => {
  const harness = createReactHarness();
  try {
    await i18n.changeLanguage('en-US');
    await page.viewport(Math.max(390, width), 844);
    harness.container.style.width = `${width}px`;
    await harness.render(<GroupWebhookDetail destination={{ agentName: 'Fixture' }} webhookId={hook.id}
      webhooks={{ hooks: [hook], error: null } as GroupWebhooksState} head={() => null} bodyStyle={{}} onDeleted={() => {}} />);
    const address = harness.container.querySelector('[data-testid="group-webhook-url"]')!;
    const copy = harness.container.querySelector<HTMLElement>('[data-testid="group-webhook-copy"]')!;
    const rect = (element: Element) => element.getBoundingClientRect();
    expect(address.textContent).toContain(hook.token);
    expect(copy.textContent).toContain('Copy URL');
    expect(rect(copy).top).toBeGreaterThanOrEqual(rect(address).bottom);
    const reset = harness.container.querySelector('[data-testid="group-webhook-reset"]')!;
    expect(rect(reset).top).toBeGreaterThanOrEqual(rect(address).bottom);
    expect(rect(address).width).toBeGreaterThan(0);
    expect(rect(address).right).toBeLessThanOrEqual(width);
    expect(rect(copy).left).toBeCloseTo(rect(address).left, 0);
    expect(rect(copy).right).toBeLessThanOrEqual(rect(address).right);
    expect(rect(reset).right).toBeCloseTo(rect(address).right, 0);
    if (width === 164) expect(rect(reset).top).toBeGreaterThanOrEqual(rect(copy).bottom);
    else expect(rect(copy).right).toBeLessThan(rect(reset).left);
    await act(async () => { copy.focus(); await userEvent.tab(); });
    expect(document.activeElement).toBe(reset);
  } finally {
    harness.cleanup();
  }
});

it.each(['create', 'rename'])('leaves IME Enter to the candidate picker when naming a webhook (%s)', async (action) => {
  const harness = createReactHarness();
  const create = vi.fn<GroupWebhooksState['create']>(async () => null);
  const update = vi.fn<GroupWebhooksState['update']>(async () => null);
  const webhooks: GroupWebhooksState = {
    hooks: [hook], error: null, create, update, setDisabled: vi.fn(), rotate: vi.fn(), remove: vi.fn(),
  };
  const props = { webhooks, destination: { agentName: 'Fixture' }, head: () => null, bodyStyle: {} };
  try {
    if (action === 'create') {
      await harness.render(<GroupWebhookList {...props} onOpen={() => {}} />);
      await clickElement(harness.container.querySelector<HTMLElement>('[data-testid="group-webhook-add"]')!);
    } else {
      await harness.render(<GroupWebhookDetail {...props} webhookId={hook.id} onDeleted={() => {}} />);
      await clickElement(harness.container.querySelector<HTMLElement>('[data-testid="integration-edit"]')!);
    }
    const id = action === 'create' ? 'group-webhook-create-name' : 'group-webhook-name';
    const input = document.querySelector<HTMLInputElement>(`[data-testid="${id}"]`)!;
    const enter = (init: KeyboardEventInit = {}) => act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }));
    });
    await act(async () => { input.focus(); });
    await typeInto(input, 'ceshi');
    await enter({ isComposing: true });
    await typeInto(input, '测试');
    await enter({ keyCode: 229 });
    expect(document.activeElement).toBe(input);
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    await typeInto(input, '测试通知');
    await enter();
    if (action === 'create') expect(create).toHaveBeenCalledExactlyOnceWith('测试通知', []);
    else expect(update).toHaveBeenCalledExactlyOnceWith(hook, { name: '测试通知' });
  } finally {
    harness.cleanup();
  }
});
