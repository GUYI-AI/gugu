import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { createReactHarness, displayIdentity, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import { bindMembers } from '../../../../../../../tests/support/rosterCells';
import { i18n, LocalizationProvider, getLocaleSnapshot, setLocalePreference } from '@/i18n';
import type { ContactGroupChat, ContactUser, ContactWithProfile, FriendRequest, PublicGroupInviteGroup } from '@gugu/core/shared/types/contacts';
import type { Device } from '@gugu/core/shared/types/chat';
import { DevicesContext, type DevicesContextValue } from '@/store/devicesContext';
import { CameraPermissionSheet } from '@/components/CameraPermissionSheet';
import { waitForEntranceSettled } from '../../../../../../../tests/support/awaitCondition';
import '@/mobile/phone-shell.css';
import '@/mobile/phone-look.css';
import '@/mobile/phone-inbox-panels.css';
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
const inviteRpc = vi.hoisted(() => ({ lookup: vi.fn(), request: vi.fn() }));
vi.mock('@/lib/contacts', async (original) => {
  const actual = await original<typeof import('@/lib/contacts')>();
  return { ...actual, contactsService: new Proxy(actual.contactsService, {
    get: (service, method, receiver) => method === 'lookupPublicGroupInvite' ? inviteRpc.lookup
      : method === 'requestGroupJoin' ? inviteRpc.request : Reflect.get(service, method, receiver),
  }) };
});

const { ContactsPanel } = await import('@/components/ContactsPanel');
const { PhonePartnersPage } = await import('@/mobile/partners/PhonePartnersPage');
let harness: ReturnType<typeof createReactHarness>;
let releaseRosters: (() => void) | undefined;
beforeEach(async () => { await page.viewport(1100, 760); });
const previousLocale = getLocaleSnapshot().preference;
afterEach(() => {
  harness?.cleanup();
  releaseRosters?.();
  releaseRosters = undefined;
  document.documentElement.removeAttribute('data-phone-root');
  document.documentElement.removeAttribute('data-theme');
  setLocalePreference(previousLocale);
});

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
      <div data-contacts-modal="" style={{ flex: 1, minHeight: 0 }}><ContactsPanel /></div>
    </div>, {
      shellTab: 'contacts',
      auth: { id: 'owner-1', email: 'owner@example.com', nickname: 'Owner' },
      contacts: { contacts: [], groupChats: [] },
      requests: { groupInvitations: [invitation] },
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
  harness = createReactHarness();
  await renderWithAppProviders(harness, <ContactsPanel scanSeed={{ route: { nav: 'new_requests' }, token: 1 }} />, { contacts: {} });
  await expect.element(page.getByTestId('new-requests')).toBeInTheDocument();
});

it('shows the directory title beside request and search actions', async () => {
  await page.viewport(347, 754);
  setLocalePreference('zh-CN');
  document.documentElement.setAttribute('data-phone-root', '');
  harness = createReactHarness();
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex';
  harness.container.setAttribute('data-phone-shell', '');
  const user = { id: 'user-1', email: 'user@example.test', nickname: 'User', gugu_number: 100000 };
  await renderWithAppProviders(harness, <LocalizationProvider><PhonePartnersPage user={user} active onPushedChange={vi.fn()} /></LocalizationProvider>, { auth: user, contacts: {} });
  expect(harness.container.querySelectorAll('[data-phone-root-list="contacts"] > .gg-pane-header > .gg-pane-actions > .gg-icon-btn')).toHaveLength(2);
  await expect.element(page.getByRole('heading', { name: '通讯录' })).toBeVisible();
  expect(harness.container.querySelector('[role="tablist"]')).toBeNull();
  await expect.element(page.getByTestId('phone-partners-add')).toHaveAccessibleName('搜索');
  await expect.element(page.getByTestId('phone-partners-requests')).toHaveAccessibleName('新的请求');
  const search = page.getByTestId('phone-partners-add').element();
  expect(search.textContent).toBe('');
  expect(search.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 1024 1024');
});

it('opens the same Requests page in the phone Partners stack', async () => {
  await page.viewport(348, 694);
  document.documentElement.setAttribute('data-phone-root', '');
  const user = { id: 'user-1', email: 'user@example.test', nickname: 'User', gugu_number: 100000 };
  harness = createReactHarness();
  await renderWithAppProviders(harness, <PhonePartnersPage user={user} active onPushedChange={vi.fn()} scanSeed={{ route: { nav: 'new_requests' }, token: 1 }} />, { contacts: {} });
  await expect.element(page.getByTestId('new-requests')).toBeInTheDocument();
  const back = harness.container.querySelector<HTMLElement>('[data-phone-header-row] [data-phone-header-round]')!;
  const header = back.closest('[data-phone-header-row]')!.getBoundingClientRect();
  const hit = back.getBoundingClientRect();
  const icon = back.querySelector('svg')!.getBoundingClientRect();
  const face = getComputedStyle(back, '::before');
  expect([hit.width, hit.height, icon.width, icon.height]).toEqual([44, 44, 20, 20]);
  expect(hit.top + hit.height / 2 - header.top).toBe(26);
  expect([face.top, face.right, face.bottom, face.left]).toEqual(['4px', '4px', '4px', '4px']);
});


async function preparePhone() {
  await page.viewport(348, 694);
  setLocalePreference('zh-CN');
  document.documentElement.dataset.theme = 'light';
  document.documentElement.setAttribute('data-phone-root', '');
  harness = createReactHarness();
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex;background:var(--bg)';
  expect(innerWidth).toBe(348);
  expect(innerHeight).toBe(694);
}
async function capture(flow: string) {
  if (!import.meta.env.VITE_PHONE_2694_A_CAPTURE) return;
  await document.fonts.ready;
  await page.screenshot({ path: `__screenshots__/phone-2694-a/${flow}-${innerWidth}x${innerHeight}.png`, animations: 'disabled' });
}

it('shows the phone scanner permission sheet with a separate cancel and enable action', async () => {
  await preparePhone();
  const onClose = vi.fn();
  await harness.render(<LocalizationProvider><CameraPermissionSheet onClose={onClose} /></LocalizationProvider>);
  const sheet = document.querySelector('[data-testid=camera-permission-sheet]')!;
  await waitForEntranceSettled(sheet);
  await expect.element(page.getByTestId('camera-permission-sheet')).toBeVisible();
  await until('the camera sheet focuses the dialog frame', () => document.activeElement === sheet);
  const description = sheet.querySelector('.gg-camera-permission-description')!;
  expect(getComputedStyle(description).fontSize).toBe('12px');
  expect(getComputedStyle(description).lineHeight).toBe('16px');
  const cameraTitle = sheet.querySelector('.gg-phone-bottom-sheet-title-row h2')!;
  expect(description.getBoundingClientRect().top - cameraTitle.getBoundingClientRect().top).toBeCloseTo(40, 0);
  await capture('F03');
  await userEvent.keyboard('{Tab}');
  expect(document.activeElement).toBe(sheet.querySelector('.gg-phone-sheet-drag-handle'));
  await userEvent.keyboard('{Tab}');
  expect(document.activeElement).toBe(sheet.querySelector('.gg-phone-bottom-sheet-close'));
  await page.getByRole('button', { name: i18n.t('main:shell.cameraPermission.cancel'), exact: true }).click();
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('shows a pending request count on the phone Partners entry with no forced failure state', async () => {
  await preparePhone();
  const user = { id: 'user-1', email: 'user@example.test', nickname: 'User', gugu_number: 100000 };
  await renderWithAppProviders(harness, <LocalizationProvider>
    <div data-phone-shell="" style={{ display: 'flex', flex: 1 }}>
      <PhonePartnersPage user={user} active onPushedChange={() => {}} />
    </div>
  </LocalizationProvider>, {
    auth: user, contacts: { contacts: [], groupChats: [], contactsStatus: 'ready', groupChatsStatus: 'ready', pendingRequestCount: 4 },
  });
  await expect.element(page.getByTestId('phone-partners-requests')).toHaveTextContent('4');
  await capture('F02-partners');
});

it('shows group-only load failure separately from an empty phone directory and retries chats', async () => {
  await preparePhone();
  const refreshChats = vi.fn(async () => {});
  const user = { id: 'user-1', email: 'user@example.test', nickname: 'User', gugu_number: 100000 };
  const draw = (groupChatsStatus: 'error' | 'ready') => renderWithAppProviders(
    harness,
    <LocalizationProvider><div data-phone-shell="" style={{ display: 'flex', flex: 1 }}>
      <PhonePartnersPage user={user} active onPushedChange={() => {}} />
    </div></LocalizationProvider>,
    { auth: user, contacts: { contacts: [], groupChats: [], contactsStatus: 'ready', groupChatsStatus, pendingRequestCount: 4 }, chat: { refreshChats } },
  );
  await draw('error');
  const failure = page.getByTestId('phone-partners-groups-status');
  await expect.element(failure).toBeVisible();
  await expect.element(page.getByTestId('phone-partners-empty')).not.toBeInTheDocument();
  await expect.element(page.getByTestId('phone-partners-requests')).toHaveTextContent('4');
  await capture('F17-groups-failed');
  await failure.getByRole('button', { name: i18n.t('contacts:common.retry') }).click();
  expect(refreshChats).toHaveBeenCalledTimes(1);
  await draw('ready');
  await expect.element(failure).not.toBeInTheDocument();
  await expect.element(page.getByTestId('phone-partners-empty')).toBeVisible();
  await capture('F17-empty');
});


it('confirms a phone invite directly on the existing token-gated card', async () => {
  await preparePhone();
  const group: PublicGroupInviteGroup = {
    id: 'fixture-group', public_id: 12345, kind: 'group', name: '测试群', member_count: 17, is_member: false,
    is_muted: null, join_mode: 'approval', join_request_status: null,
  };
  inviteRpc.lookup.mockResolvedValue({ status: 'available', group });
  inviteRpc.request.mockResolvedValue({ status: 'pending', group: { ...group, join_request_status: 'pending' } });
  const user = { id: 'user-1', email: 'user@example.test', nickname: 'User', gugu_number: 100000 };
  await renderWithAppProviders(harness, <LocalizationProvider>
    <div data-phone-shell="" style={{ display: 'flex', flex: 1 }}>
      <PhonePartnersPage user={user} active onPushedChange={() => {}}
        scanSeed={{ token: 1, route: { nav: 'group_join', publicId: group.public_id, joinToken: 'fixture-token' } }} />
    </div>
  </LocalizationProvider>, { auth: user, contacts: {} });
  const sheet = page.getByTestId('group-invite-join-sheet');
  const card = sheet.getByTestId('group-invite-card');
  await expect.element(card).toBeVisible();
  const frame = document.querySelector('[data-testid=group-invite-join-sheet]')!;
  await until('the invitation sheet focuses the dialog frame', () => document.activeElement === frame);
  await capture('F11-invite-scan-origin');
  await capture('F14');
  await userEvent.keyboard('{Tab}');
  expect(document.activeElement).toBe(frame.querySelector('.gg-phone-sheet-drag-handle'));
  await userEvent.keyboard('{Tab}');
  expect(document.activeElement).toBe(frame.querySelector('.gg-phone-bottom-sheet-close'));
  await card.getByRole('button', { name: /申请加入/ }).click();
  await expect.element(card).toHaveAttribute('data-state', 'pending');
  expect(inviteRpc.request).toHaveBeenCalledExactlyOnceWith(group.public_id, 'fixture-token');
});


it('opens existing phone request and add-contact pages from Partners', async () => {
  await preparePhone();
  const user = { id: 'user-1', email: 'user@example.test', nickname: 'User', gugu_number: 100000 };
  const sender: ContactUser = { id: 'incoming-friend', type: 'human', display_name: '向一帆', avatar: null };
  const request: FriendRequest = {
    id: 'incoming-1', sender_id: sender.id, receiver_id: user.id, sender, status: 'pending',
    message: '你好，想加你为联系人。', created_at: '2026-12-10T01:00:00Z',
  };
  await renderWithAppProviders(harness, <LocalizationProvider><div data-phone-shell="" style={{ display: 'flex', flex: 1 }}>
    <PhonePartnersPage user={user} active onPushedChange={() => {}} />
  </div></LocalizationProvider>, {
    auth: user, contacts: { contacts: [], groupChats: [], contactsStatus: 'ready', groupChatsStatus: 'ready', },
    requests: { friendRequests: [{ direction: 'received', request }] },
  });
  await page.getByTestId('phone-partners-requests').click();
  await until('the requests page opens', () => !!document.querySelector('[data-partner-page=requests]'));
  const requests = page.elementLocator(document.querySelector('[data-partner-page=requests]')!);
  await expect.element(requests.getByText('向一帆')).toBeVisible();
  const requestsHeader = document.querySelector('[data-partner-page="requests"] [data-phone-header-row]')!;
  const requestsTitle = document.createRange();
  requestsTitle.selectNode(requestsHeader.lastChild!);
  expect(getComputedStyle(requestsHeader).fontSize).toBe('15px');
  expect(requestsTitle.getBoundingClientRect().left).toBeCloseTo(68, 0);
  await capture('F12');
  await requests.getByRole('button', { name: i18n.t('contacts:common.back') }).click();
  await page.getByTestId('phone-partners-add').click();
  const input = document.querySelector('[data-partner-page="add"] [data-slot="search-field-input"]')!;
  expect(getComputedStyle(input).fontSize).toBe('15px');
  expect(getComputedStyle(input).lineHeight).toBe('20px');
  await expect.element(page.getByTestId('friend-search-my-id')).toBeVisible();
  const addHeader = document.querySelector('[data-partner-page="add"] [data-phone-header-row]')!;
  expect(addHeader.textContent).toContain('搜索');
  expect(document.querySelector('[data-partner-page="add"]')!.textContent).not.toContain('找人');
  const addTitle = document.createRange();
  addTitle.selectNode(addHeader.lastChild!);
  expect(getComputedStyle(addHeader).fontSize).toBe('15px');
  expect(addTitle.getBoundingClientRect().left).toBeCloseTo(68, 0);
  await capture('F13');
});

it('shows the phone friend and external-agent details and reopens the same external contact', async () => {
  await preparePhone();
  const user = { id: 'user-1', email: 'user@example.test', nickname: 'User', gugu_number: 100000 };
  const agent: ContactWithProfile = { id: 'agent-1', type: 'agent', owner_user_id: 'another-user', gugu_number: 100001, display_name: '设计助手', avatar: null, created_at: '2026-12-05T00:00:00Z', desired_status: 'online', bio: null, device_id: null, project_path: '/fixture/design' };
  const friend: ContactUser = { id: 'friend-1', type: 'human', gugu_number: 100002, display_name: '好友样例', alias: null, avatar: null, email: 'friend@example.test' };
  const common: ContactGroupChat = { id: 'shared-room', public_id: 216015, kind: 'group', name: '界面评审', avatar_url: null, is_muted: false };
  releaseRosters = bindMembers(user.id, { [common.id]: [user.id, agent.id, friend.id] });
  const draw = (externalContact?: { id: string }) => renderWithAppProviders(harness,
    <LocalizationProvider><div data-phone-shell="" style={{ display: 'flex', flex: 1 }}>
      <PhonePartnersPage user={user} active externalContact={externalContact} onPushedChange={() => {}} />
    </div></LocalizationProvider>, {
      auth: user, contacts: { contacts: [agent, friend], groupChats: [common], contactsStatus: 'ready', groupChatsStatus: 'ready' },
    });
  const profile = () => document.querySelector('[data-phone-directory-profile]');
  const back = () => page.elementLocator(profile()!).getByRole('button', { name: i18n.t('contacts:panel.backToContactList') }).click();
  await draw({ id: agent.id });
  await until('the requested profile renders', () => !!profile()?.textContent?.includes(agent.display_name));
  expect(profile()!.querySelector('[data-common-group-card=shared-room]')).not.toBeNull();
  await capture('F15');
  await back();
  await until('Back closes the profile', () => profile() === null);
  await draw({ id: agent.id });
  await until('the requested profile renders', () => !!profile()?.textContent?.includes(agent.display_name));
  await back();
  await page.getByTestId('phone-partners-friend').click();
  await expect.element(page.getByTestId('contacts-detail-alias-input')).toBeVisible();
  await expect.element(page.getByTestId('contacts-detail-send-message-button')).toBeVisible();
  expect(profile()!.querySelector('[data-common-group-card=shared-room]')).not.toBeNull();
  await capture('F16');
});

it('expands agents inline under their device and folds them without navigating', async () => {
  await preparePhone();
  const user = { id: 'user-1', email: 'user@example.test', nickname: 'User', gugu_number: 100000 };
  const agents: ContactWithProfile[] = Array.from({ length: 6 }, (_, index) => ({
    id: `agent-${index}`, type: 'agent', owner_user_id: user.id, gugu_number: 100100 + index, display_name: `Long agent name number ${index} on this machine`,
    avatar: null, created_at: '2026-12-05T00:00:00Z', desired_status: 'online', bio: null, device_id: 'aibox', project_path: null,
  }));
  const draw = (contacts: ContactWithProfile[]) => renderWithAppProviders(harness, <LocalizationProvider><div data-phone-shell="" style={{ display: 'flex', flex: 1 }}>
    <PhonePartnersPage user={user} active onPushedChange={() => {}} />
  </div></LocalizationProvider>, {
    auth: user, contacts: { contacts, groupChats: [], contactsStatus: 'ready', groupChatsStatus: 'ready' },
  });
  await draw(agents);
  const root = document.querySelector('[data-testid=phone-partners]')!;
  await until('the device row renders', () => root.querySelectorAll('[data-testid=contacts-section-nav]').length === 1);
  const row = root.querySelector('[data-testid=contacts-section-nav]')!;
  expect(row.textContent).toContain('6');
  const icon = row.querySelector('.gg-list-row-leading')!;
  const layer = () => getComputedStyle(icon, '::after').opacity;
  expect(layer()).toBe('0');
  expect(row.querySelector('.gg-list-row-trailing')).toBeNull();
  expect(row.querySelectorAll('svg')).toHaveLength(1);
  expect(agents.some((agent) => root.textContent!.includes(agent.display_name))).toBe(false);
  const toggle = page.getByTestId('phone-directory-agents');
  expect(toggle.element().querySelector('svg')).toBeNull();
  expect(toggle.element().lastElementChild?.textContent).toBe('6');
  await toggle.click();
  await expect.element(toggle).toHaveAttribute('aria-expanded', 'false');
  await until('folded device takes no space', () => row.closest('[data-slot=collapse-panel]')!.getBoundingClientRect().height === 0);
  await toggle.click();
  await capture('partners-device-row');
  await page.getByTestId('contacts-section-nav').click();
  const device = row.parentElement!;
  const families = () => device.querySelector('[data-testid=agent-families]');
  await until('device expands inline', () => (families()?.closest('[data-slot=collapse-panel]')?.getBoundingClientRect().height ?? 0) >= 6 * 44);
  expect(row.getAttribute('aria-expanded')).toBe('true');
  await until('stack fans out', () => layer() === '0.5');
  expect(families()!.getBoundingClientRect().height).toBe(6 * 44);
  expect(document.querySelector('[data-partner-page=device]')).toBeNull();
  expect(agents.every((agent) => device.textContent!.includes(agent.display_name))).toBe(true);
  const contentLeft = row.getBoundingClientRect().left;
  const node = device.querySelector('[data-testid=agent-families] [data-contact-id]')!;
  const avatar = node.firstElementChild!.getBoundingClientRect();
  expect(avatar.left).toBeCloseTo(contentLeft + 32, 0);
  expect(avatar.width).toBe(24);
  expect(node.querySelector('[data-agent-name]')!.getBoundingClientRect().left - avatar.right).toBeCloseTo(10, 0);
  const [first, second] = [...device.querySelectorAll('[data-testid=agent-families] [data-contact-id]')].map((row) => row.firstElementChild!.getBoundingClientRect().top);
  const title = row.querySelector('.gg-list-row-title')!.getBoundingClientRect();
  expect(first + avatar.height / 2 - (title.top + title.height / 2)).toBeCloseTo(34, 0);
  expect(row.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
  expect(node.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
  expect(second - first).toBeCloseTo(44, 0);
  await capture('partners-device-inline');
  await page.elementLocator(row).click();
  await until('device folds', () => families()?.closest('[data-slot=collapse-panel]')?.getBoundingClientRect().height === 0);
  expect(row.getAttribute('aria-expanded')).toBe('false');
  await until('stack folds back', () => layer() === '0');
  await page.elementLocator(row).click();
  await draw([]);
  await until('removed device leaves no orphan rows', () => !root.querySelector('[data-testid=agent-families]'));
});

// A device that is not connected says so beside its count on the phone (Offline); a connected one says nothing.
it('marks an offline device row on Partners and leaves an online one unmarked', async () => {
  await preparePhone();
  const user = { id: 'user-1', email: 'user@example.test', nickname: 'User', gugu_number: 100000 };
  const device = (device_id: string, is_online: boolean): Device => ({ device_id, label: device_id, hostname: device_id, platform: 'linux', status: is_online ? 'online' : 'offline', last_seen_at: '2026-12-17T00:00:00Z', is_online, capabilities: {} as Device['capabilities'] });
  const agent = (id: string, device_id: string): ContactWithProfile => ({
    id, type: 'agent', owner_user_id: user.id, gugu_number: 100200, display_name: id, avatar: null, created_at: '2026-12-05T00:00:00Z',
    desired_status: 'online', bio: null, device_id, project_path: null,
  });
  const devices: DevicesContextValue = { devices: [device('aibox', true), device('thinkpad', false)], loading: false, error: null, refresh: async () => {}, rename: async () => {}, remove: async () => {}, listBoundAgents: async () => [] };
  await renderWithAppProviders(harness, <LocalizationProvider><DevicesContext.Provider value={devices}><div data-phone-shell="" style={{ display: 'flex', flex: 1 }}>
    <PhonePartnersPage user={user} active onPushedChange={() => {}} />
  </div></DevicesContext.Provider></LocalizationProvider>, {
    auth: user, contacts: { contacts: [agent('agent-on', 'aibox'), agent('agent-off', 'thinkpad')], groupChats: [], contactsStatus: 'ready', groupChatsStatus: 'ready' },
  });
  const row = (key: string) => document.querySelector(`[data-testid=phone-partners] [data-testid=contacts-section-nav][data-section-key="${key}"]`);
  await until('both device rows render', () => !!row('aibox') && !!row('thinkpad'));
  expect(getComputedStyle(row('aibox')!.parentElement!, '::after').content).toBe('none');
  const offline = i18n.t('contacts:panel.deviceOffline');
  expect(row('thinkpad')!.querySelector('.gg-list-row-meta')!.textContent).toBe(`${offline}1`);
  expect(row('aibox')!.querySelector('.gg-list-row-meta')!.textContent).toBe('1');
});

// Design 12-17: a friend request, a join request and a group invitation are one row skeleton, measured. The time is on the
// name's line; the actions or the status are on the second line, whose place does not depend on having buttons; the
// right action lines up with the time. Phone: avatar 36, rows at least 64, actions are words 16 apart whose tap area
// (taking no layout) is at least 44 wide and runs from the bottom of the time's line to the row's bottom (35 at text size 1), so
// tapping the time opens the row instead of accepting; second line on one baseline. Desktop: avatar 32, second line 28,
// equal-width buttons ≥76 × 28, gap 8.
const shapeUser = { id: 'user-1', email: 'user@example.test', nickname: 'User', gugu_number: 100000 };
const shapeFriend: ContactUser = { id: 'shape-friend', type: 'human', display_name: '向一帆', avatar: null };
const shapeAccepted: ContactUser = { id: 'shape-accepted', type: 'human', display_name: '林一', avatar: null };
const shapeContacts = { contacts: [], groupChats: [], contactsStatus: 'ready' as const, groupChatsStatus: 'ready' as const };
const shapeRequests = {
  friendRequests: [{ direction: 'received' as const, request: { id: 'shape-fr', sender_id: shapeFriend.id, receiver_id: shapeUser.id, sender: shapeFriend, status: 'pending' as const, message: null, created_at: '2026-12-10T03:00:00Z' } satisfies FriendRequest },
    { direction: 'received' as const, request: { id: 'shape-done', sender_id: shapeAccepted.id, receiver_id: shapeUser.id, sender: shapeAccepted, status: 'accepted' as const, message: null, created_at: '2026-12-09T00:00:00Z' } satisfies FriendRequest }],
  groupJoinRequests: [{ id: 'shape-join', chat_id: 'g-2', requester_user_id: 'shape-joiner', requester_type: 'human' as const, requested_by_user_id: null, message: null, status: 'pending' as const, created_at: '2026-12-10T02:00:00Z', group: { id: 'g-2', name: '产品组', avatar_url: null } }],
  groupInvitations: [{ id: 'shape-inv', chat_id: 'g-1', group_name: '论文评审', inviter_user_id: 'shape-inviter', inviter_type: 'human' as const, inviter_name: '周一', inviter_owner_name: '',
    invitee_user_id: shapeUser.id, invitee_name: 'User', invitee_type: 'human' as const, decision_user_id: shapeUser.id, owner_will_join: false, message: '', status: 'pending' as const, created_at: '2026-12-10T01:00:00Z' }],
};
const shapeChat = { identitiesById: { 'shape-joiner': displayIdentity('shape-joiner', { display_name: '申请人甲' }) } };

// Where a piece of text sits on its baseline: the bottom of its text box minus its font's descent.
const fontMeter = document.createElement('canvas').getContext('2d')!;
function baselineOf(element: HTMLElement) {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, { acceptNode: (node) => node.textContent!.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP });
  const text = walker.nextNode()!;
  const range = document.createRange();
  range.selectNodeContents(text);
  fontMeter.font = getComputedStyle(text.parentElement!).font;
  return range.getBoundingClientRect().bottom - fontMeter.measureText(text.textContent!).fontBoundingBoxDescent;
}

function measureRows() {
  const rows = [...document.querySelectorAll<HTMLElement>('.nfp-reqrow')];
  return rows.map((row) => {
    const [first, second] = row.querySelectorAll<HTMLElement>('.gg-list-row-line');
    const name = first.querySelector<HTMLElement>('.nfp-name')!.getBoundingClientRect();
    const time = first.querySelector<HTMLElement>('.gg-list-row-meta')!.getBoundingClientRect();
    const buttons = [...row.querySelectorAll<HTMLElement>('.nfp-reqactions > button')];
    const boxes = buttons.map((button) => button.getBoundingClientRect());
    const words = buttons.map((button) => { const range = document.createRange(); range.selectNodeContents(button); return range.getBoundingClientRect(); });
    const hit = (button: HTMLElement, x: number, y: number) => document.elementFromPoint(x, y)?.closest('button') === button;
    const trailing = second.querySelector<HTMLElement>('.gg-list-row-trailing')!;
    const textTop = (element: HTMLElement) => { const range = document.createRange(); range.selectNodeContents(element); return range.getBoundingClientRect().top; };
    return {
      buttons: buttons.length,
      rowHeight: Math.round(row.getBoundingClientRect().height),
      secondLine: Math.round(second.getBoundingClientRect().height),
      avatar: Math.round(row.querySelector<HTMLElement>('.gg-list-row-leading > *')!.getBoundingClientRect().width),
      widths: boxes.map((box) => Math.round(box.width)),
      height: boxes.length ? Math.round(boxes[1].height) : null,
      gap: boxes.length ? Math.round(boxes[1].left - boxes[0].right) : null,
      wordGap: words.length ? Math.round(words[1].left - words[0].right) : null,
      sameLine: Math.abs((name.top + name.bottom) / 2 - (time.top + time.bottom) / 2) <= 1,
      buttonEdgeVsTime: boxes.length ? Math.round(boxes[1].right - time.right) : null,
      wordEdgeVsTime: words.length ? Math.round(words[1].right - time.right) : null,
      // The tap area, scanned 1 px at a time through the word's middle: [at least 44 wide, how tall] (the words are smaller).
      tap: buttons.map((button, index) => {
        const box = boxes[index], mid = (box.top + box.bottom) / 2, centre = (box.left + box.right) / 2;
        let wide = 0, tall = 0;
        for (let x = box.left - 60; x <= box.right + 60; x++) if (hit(button, x, mid)) wide++;
        for (let y = mid - 40; y <= mid + 40; y++) if (hit(button, centre, y)) tall++;
        return [wide >= 44, tall];
      }),
      // What a tap opens elsewhere on the row: the time (left, middle, right, and 1 px above the bottom of its line), the middle
      // of the gap between the words and the description open the row; just past the row's right edge is not a button.
      elsewhere: buttons.length ? (() => {
        const at = (x: number, y: number) => { const element = document.elementFromPoint(x, y); return element?.closest('button') ? 'button' : element?.closest('.nfp-reqrow') === row ? 'row' : 'other'; };
        const timeMid = (time.top + time.bottom) / 2, rowBox = row.getBoundingClientRect(), wordMid = (words[1].top + words[1].bottom) / 2;
        const description = second.querySelector<HTMLElement>('.gg-list-row-subtitle')!.getBoundingClientRect();
        return [at(time.left + 1, timeMid), at((time.left + time.right) / 2, timeMid), at(time.right - 1, timeMid), at((time.left + time.right) / 2, time.bottom - 1),
          at((words[0].right + words[1].left) / 2, wordMid), at((description.left + description.right) / 2, wordMid), at(rowBox.right + 1, wordMid) === 'button' ? 'button' : 'not a button'];
      })() : null,
      // The two areas do not meet: the left one's last hit column is left of the right one's first.
      apart: buttons.length ? (() => {
        const columns = (button: HTMLElement, box: DOMRect) => { const mid = (box.top + box.bottom) / 2, xs: number[] = []; for (let x = box.left - 60; x <= box.right + 60; x++) if (hit(button, x, mid)) xs.push(x); return xs; };
        const left = columns(buttons[0], boxes[0]), right = columns(buttons[1], boxes[1]);
        return Math.max(...left) < Math.min(...right);
      })() : null,
      nameToDescription: Math.round(textTop(second.querySelector<HTMLElement>('.gg-list-row-subtitle')!) - textTop(first.querySelector<HTMLElement>('.nfp-name')!)),
      baselineDelta: Math.round((baselineOf(trailing) - baselineOf(second.querySelector<HTMLElement>('.gg-list-row-subtitle')!)) * 10) / 10,
    };
  });
}

it('gives the three kinds of request one row shape on the phone', async () => {
  await preparePhone();
  setLocalePreference('en-US');
  // As wide as the phone, as the app's shell is: a flex item would otherwise grow to the longest description.
  await renderWithAppProviders(harness, <LocalizationProvider><div data-phone-shell="" style={{ display: 'flex', flex: 1, minWidth: 0 }}>
    <PhonePartnersPage user={shapeUser} active onPushedChange={() => {}} />
  </div></LocalizationProvider>, { auth: shapeUser, contacts: shapeContacts, requests: shapeRequests, chat: shapeChat });
  await page.getByTestId('phone-partners-requests').click();
  await until('four request rows', () => document.querySelectorAll('[data-partner-page=requests] .nfp-reqrow').length === 4);
  const shapes = measureRows();
  expect(shapes.map((shape) => shape.buttons)).toEqual([2, 2, 2, 0]);
  // The second line sits at one place whether it holds words to tap or a status (design 12-17: was 22 vs 24).
  expect(new Set(shapes.map((shape) => shape.nameToDescription)).size).toBe(1);
  for (const shape of shapes) {
    expect([shape.avatar, shape.rowHeight, shape.sameLine]).toEqual([36, 64, true]);
    expect(Math.abs(shape.baselineDelta)).toBeLessThanOrEqual(0.5);
  }
  for (const shape of shapes.filter((shape) => shape.buttons)) {
    expect([shape.wordGap, shape.wordEdgeVsTime, shape.tap, shape.apart]).toEqual([16, 0, [[true, 35], [true, 35]], true]);
    expect(shape.elsewhere).toEqual(['row', 'row', 'row', 'row', 'row', 'row', 'not a button']);
    expect(shape.height).toBeLessThan(44);
  }
  expect([...document.querySelectorAll('.nfp-reqactions')].map((actions) => actions.textContent)).toEqual(['IgnoreAccept', 'DeclineAccept', 'DeclineAccept']);
  // The area's top follows the text size (it is the bottom of the time's line), so at a smaller size tapping the time
  // still opens the row: left, middle, right and 1 px above the bottom of its line.
  document.documentElement.style.setProperty('--text-scale', '0.85');
  try {
    const small = measureRows().filter((shape) => shape.buttons);
    expect(small.length).toBe(3);
    for (const shape of small) expect(shape.elsewhere!.slice(0, 4)).toEqual(['row', 'row', 'row', 'row']);
  } finally {
    document.documentElement.style.removeProperty('--text-scale');
  }
});

it('gives the three kinds of request one row shape on desktop', async () => {
  harness = createReactHarness();
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex';
  await renderWithAppProviders(harness,
    <div data-desktop-shell="" style={{ display: 'flex', flex: 1, minHeight: 0 }}>
      <div data-contacts-modal="" style={{ flex: 1, minHeight: 0 }}><ContactsPanel /></div>
    </div>, { shellTab: 'contacts', auth: shapeUser, contacts: shapeContacts, requests: shapeRequests, chat: { ...shapeChat, chats: [] } });
  await page.elementLocator(harness.container.querySelector<HTMLElement>(`[data-testid="${AUTOMATION_TEST_IDS.contactsNewFriendsNav}"]`)!).click();
  await until('four request rows', () => document.querySelectorAll('.nfp-reqrow').length === 4);
  const shapes = measureRows();
  expect(shapes.map((shape) => shape.buttons)).toEqual([2, 2, 2, 0]);
  for (const shape of shapes) expect([shape.avatar, shape.secondLine, shape.sameLine]).toEqual([32, 28, true]);
  for (const shape of shapes.filter((shape) => shape.buttons)) {
    expect(shape.widths[0]).toBe(shape.widths[1]);
    expect(shape.widths[0]).toBeGreaterThanOrEqual(76);
    expect([shape.height, shape.gap, shape.buttonEdgeVsTime]).toEqual([28, 8, 0]);
  }
});
