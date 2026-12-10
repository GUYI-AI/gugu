import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import { i18n } from '@/i18n';
import { AUTOMATION_TEST_IDS } from '@/lib/automationDom';
import type { GroupInvitation } from '@/lib/groupInvitations';
import '@/i18n/registerMainCatalog';
import '@/i18n/registerMessagingCatalog';
import '@/i18n/registerContactsCatalog';
import '@/styles/tokens.css';
import '@/styles/desktop-shell.css';
import '@renderer/index.css';

vi.mock('@gugu/core/cloud/config', async (original) => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }));
vi.mock('@/lib/chat', () => import('../../../../../../../tests/support/contactsChatServiceTestDouble'));
vi.mock('@/hooks/useAgentDisplayStatus', () => import('../../../../../../../tests/support/agentDisplayStatusTestDouble'));
const { ContactsPanel } = await import('@/components/ContactsPanel');
const { PhonePartnersPage } = await import('@/mobile/partners/PhonePartnersPage');
let harness: ReturnType<typeof createReactHarness>;
beforeEach(async () => { await page.viewport(1100, 760); });
afterEach(() => { harness?.cleanup(); });

// A shared Agent's invitation in the Contacts modal: the row ends in two buttons, and its name and the line naming the
// group must still be readable next to them (the list column used to keep 400px free for the drawer: ~240px were left).
it('a group invitation row in the contacts modal shows who invites and to which group', async () => {
  const invitation: GroupInvitation = {
    id: 'inv-1', chat_id: 'chat-1', group_name: 'Helper、Bob', inviter_user_id: 'agent-1', inviter_type: 'agent',
    inviter_name: 'Helper', inviter_owner_name: 'Alice', invitee_user_id: 'owner-1', invitee_name: 'Owner', invitee_type: 'human',
    decision_user_id: 'owner-1', owner_will_join: false, message: '', status: 'pending', created_at: '2026-11-30T00:00:00Z',
  };
  harness = createReactHarness();
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex';
  await renderWithAppProviders(harness,
    <div data-desktop-shell="" style={{ display: 'flex', flex: 1, minHeight: 0 }}>
      <div data-contacts-modal="" style={{ flex: 1, minHeight: 0 }}><ContactsPanel mobile={false} /></div>
    </div>, {
      shellTab: 'contacts',
      auth: { id: 'owner-1', email: 'owner@example.com', nickname: 'Owner' },
      contacts: { contacts: [], groupChats: [], groupInvitations: [invitation] },
      chat: { chats: [] },
    });
  await page.elementLocator(harness.container.querySelector<HTMLElement>(`[data-testid="${AUTOMATION_TEST_IDS.contactsNewFriendsNav}"]`)!).click();
  await until('invitation row renders', () => !!harness.container.querySelector('[data-testid="group-invitation"]'));
  const row = harness.container.querySelector<HTMLElement>('[data-testid="group-invitation"]')!;
  const title = row.querySelector<HTMLElement>('.gg-list-row-title')!;
  const subtitle = row.querySelector<HTMLElement>('.gg-list-row-subtitle')!;
  expect(title.textContent).toBe('Helper');
  expect(subtitle.textContent).toContain('Helper、Bob');
  // Readable, not squeezed: the name is whole and the line has room for its words.
  expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth);
  expect(subtitle.getBoundingClientRect().width).toBeGreaterThan(200);
});

it('opens the existing desktop Requests page from an outside request without clicking the sidebar', async () => {
  const opened = vi.fn();
  harness = createReactHarness();
  await renderWithAppProviders(harness, <ContactsPanel onRequestsOpened={opened} />, { contacts: {} });
  await expect.element(page.getByTestId('new-requests')).toBeInTheDocument();
  expect(opened).toHaveBeenCalledTimes(1);
});

it('opens the same Requests page in the phone Partners stack', async () => {
  await page.viewport(390, 844);
  const opened = vi.fn();
  const user = { id: 'user-1', email: 'user@example.test', nickname: 'User' };
  harness = createReactHarness();
  await renderWithAppProviders(harness, <PhonePartnersPage user={user} active onOpenMe={vi.fn()} onPushedChange={vi.fn()} onRequestsOpened={opened} />, { contacts: {} });
  await expect.element(page.getByRole('tab', { name: i18n.t('contacts:friendRequests.groupTab'), selected: true })).toBeInTheDocument();
  expect(opened).toHaveBeenCalledTimes(1);
});
