import { act } from 'react';
import { GroupWebhookDetail, GroupWebhookList } from '@/components/chat/GroupWebhookPages';
import type { GroupWebhook } from '@/lib/groups/groupWebhooks';
import type { GroupWebhooksState } from '@/components/chat/useGroupWebhooks';
import { until } from '../../../../../../../tests/support/awaitCondition';
import { clickElement, createReactHarness, typeInto } from '../../../../../../../tests/support/testHarness';
import { expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import '@/styles/tokens.css';
import '@renderer/index.css';

vi.mock('@gugu/core/cloud/config', async original => ({
  ...await original<object>(), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'fixture',
}));

const hook: GroupWebhook = {
  chatId: 'fixture-group', createdBy: null, id: 'fixture', token: 'ggwh_synthetic_fixture', name: 'Fixture', targetUserIds: [],
  createdAt: '2026-01-01T00:00:00.000Z', createdByName: null, disabledAt: null, lastUsedAt: null,
};

it('fits the entire address above the right-aligned copy button only on narrow screens', async () => {
  const harness = createReactHarness();
  try {
    await page.viewport(390, 844);
    await harness.render(<GroupWebhookDetail destination={{ agentName: 'Fixture' }} webhookId={hook.id}
      webhooks={{ hooks: [hook], error: null } as GroupWebhooksState} head={() => null} bodyStyle={{}} onDeleted={() => {}} />);
    const address = harness.container.querySelector('[data-testid="group-webhook-url"]')!;
    const copy = harness.container.querySelector('[data-testid="group-webhook-copy"]')!;
    const rect = (element: Element) => element.getBoundingClientRect();
    expect(address.textContent).toContain(hook.token);
    expect(rect(copy).top).toBeGreaterThanOrEqual(rect(address).bottom);
    expect(rect(copy).right).toBeCloseTo(rect(address).right, 0);
    await page.viewport(1200, 900);
    // The viewport can already be wide while the page still renders the phone column from before the resize event.
    await until('the webhook address switches to a row', () => getComputedStyle(address.parentElement!).flexDirection === 'row');
    expect(rect(copy).left).toBeGreaterThan(rect(address).right);
  } finally {
    harness.cleanup();
  }
});

it.each(['create', 'rename'])('leaves IME Enter to the candidate picker when naming a webhook (%s)', async (action) => {
  const harness = createReactHarness();
  const create = vi.fn<GroupWebhooksState['create']>(async () => null);
  const update = vi.fn<GroupWebhooksState['update']>(async () => null);
  const webhooks: GroupWebhooksState = {
    hooks: [hook], error: null, refused: false, create, update, setDisabled: vi.fn(), rotate: vi.fn(), remove: vi.fn(),
  };
  const props = { webhooks, destination: { agentName: 'Fixture' }, head: () => null, bodyStyle: {} };
  try {
    if (action === 'create') {
      await harness.render(<GroupWebhookList {...props} onOpen={() => {}} />);
      await clickElement(harness.container.querySelector<HTMLElement>('[data-testid="group-webhook-add"]')!);
    } else {
      await harness.render(<GroupWebhookDetail {...props} webhookId={hook.id} onDeleted={() => {}} />);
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
