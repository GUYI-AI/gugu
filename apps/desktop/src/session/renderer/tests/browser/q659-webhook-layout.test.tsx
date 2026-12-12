import { GroupWebhookDetail } from '@/components/chat/GroupWebhookPages';
import type { GroupWebhook } from '@/lib/groups/groupWebhooks';
import type { GroupWebhooksState } from '@/components/chat/useGroupWebhooks';
import { createReactHarness } from '../../../../../../../tests/support/testHarness';
import { expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import '@/styles/tokens.css';
import '@renderer/index.css';

vi.mock('@gugu/core/cloud/config', async original => ({
  ...await original<object>(), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'fixture',
}));

it('fits the entire address above the right-aligned copy button only on narrow screens', async () => {
  const harness = createReactHarness();
  const hook: GroupWebhook = {
    chatId: 'fixture-group', createdBy: null, id: 'fixture', token: 'ggwh_synthetic_fixture', name: 'Fixture', targetUserIds: [],
    createdAt: '2026-01-01T00:00:00.000Z', createdByName: null, disabledAt: null, lastUsedAt: null,
  };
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
    expect(rect(copy).left).toBeGreaterThan(rect(address).right);
  } finally {
    harness.cleanup();
  }
});
