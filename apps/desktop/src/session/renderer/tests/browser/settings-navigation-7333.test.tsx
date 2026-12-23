import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { UiPortalContainerProvider } from '@gugu/session-ui/react/primitives';
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import { UI_EVENTS } from '@/lib/uiEvents';
import { SettingsNav } from '@/components/settings/SettingsNav';
import { TourBubble } from '@/components/productTour/TourBubble';
import { ProductTour } from '@/components/productTour/ProductTour';
import { TOUR_STEPS, type ProductTourState } from '@/lib/productTour';
import type { AuthUser } from '@/store/auth';
import type { FileStorageOverview } from '@/lib/fileStorage';
import { SETTINGS_SECTIONS, type ActiveSection } from '@gugu/core/shared/enums/settingsSectionModels';
import { i18n, LocalizationProvider } from '@/i18n';
import '@/i18n/registerMainCatalog';
import '@/i18n/registerSettingsCatalog';
import '@/i18n/registerContactsCatalog';
import '@/i18n/registerMessagingCatalog';
import '@/components/settings/settings.css';
import '@/styles/tokens.css';
import '@/mobile/phone-shell.css';
import '@/mobile/phone-look.css';

const tourFixture = vi.hoisted(() => ({ value: null as ProductTourState | null, storage: null as FileStorageOverview | null, phone: false }));
vi.mock('@/lib/productTour', async original => ({ ...await original<object>(), useProductTourState: () => ({ state: 'value', value: tourFixture.value, stale: false, error: null }), saveProductTourState: vi.fn(async () => {}) }));
vi.mock('@/platform', async original => {
  const actual = await original<typeof import('@/platform')>();
  return { ...actual, platform: {
    ...actual.platform,
    get kind() { return tourFixture.phone ? 'capacitor' : 'electron'; },
    get capabilities() { return tourFixture.phone ? { ...actual.platform.capabilities, notifications: true } : actual.platform.capabilities; },
    get systemPermissions() { return tourFixture.phone ? ['notifications', 'batteryOptimization'] as const : actual.platform.systemPermissions; },
    checkSystemPermission: (permission: Parameters<typeof actual.platform.checkSystemPermission>[0]) => tourFixture.phone
      ? Promise.resolve('prompt' as const) : actual.platform.checkSystemPermission(permission),
  } };
});

vi.mock('@gugu/core/cloud/config', async (original) => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }));
vi.mock('@/store/devicesRead', () => ({ readDevices: async () => [] }));
vi.mock('@/mobile/phone-device/nativePhoneActions', async original => {
  const actual = await original<typeof import('@/mobile/phone-device/nativePhoneActions')>();
  return { ...actual, nativePhoneActions: { ...actual.nativePhoneActions,
    deviceInfo: async () => ({ brand: 'Google', manufacturer: 'Google', install_key: 'fixture', registration_id: 'fixture' }),
  } };
});
vi.mock('@/lib/accountLinkingAdapter', async original => ({
  ...await original<object>(),
  accountGoogleAvailable: () => true,
  cancelAccountGoogle: async () => {},
  createAccountLinking: () => ({
    read: async () => ({
      email: 'y@example.test', app_metadata: { provider: 'email' }, user_metadata: {},
      identities: ['email', 'google'].map(provider => ({ provider, identity_data: { email: 'y@example.test' } })),
    }),
    hasPendingUnlink: () => false, dispose: () => {},
  }),
}));

// File storage is a key of the account's own settings row (lib/ownSettings): an empty row = the defaults.
vi.mock('@gugu/core/cloud/userSettings', async (original) => ({ ...await original<object>(), readUserSettingsConfig: async () => ({}) }));
vi.mock('@/lib/fileStorage', async (original) => {
  const { DEFAULT_FILE_STORAGE } = await import('@gugu/core/shared/fileStorage');
  return {
    ...await original<object>(),
    readFileStorage: async () => ({ ...DEFAULT_FILE_STORAGE }),
    readFileStorageOverview: async () => tourFixture.storage ?? ({
      total_bytes: 0, count: 0, expiring_7d_bytes: 0,
      classes: { temporary: { bytes: 0, count: 0 }, image: { bytes: 0, count: 0 }, kept: { bytes: 0, count: 0 } },
      groups: [], expiring: [], machines: [],
    }),
  };
});
// A team account is one under a team session (App wraps it in TeamProvider); the team service is a double.
vi.mock('../../../../../edition-team/ui/runtime', async () => (await import('../../../../../edition-team/tests/fixtures/teamEdition')).teamRuntimeDouble);
const { mockTeamApi, teamApiDouble } = await import('../../../../../edition-team/tests/fixtures/teamEdition');
teamApiDouble.current = mockTeamApi('member');
const { TeamProvider } = await import('../../../../../edition-team/ui/context');
const { SettingsPanel } = await import('@/components/SettingsPanel');
const { ChatListPanel } = await import('@/components/ChatListPanel');
// app-state-ref is bound when app-state loads; this import loaded app-state only through remote-hosts-store.
await import('@renderer/lib/stores/app-state');

// Apps and Phone are specific to the phone shell.
const desktopSections = SETTINGS_SECTIONS.filter((section) => section !== 'apps' && section !== 'phone' && section !== 'connectors');
const personalDesktopRows = [
  'settings-nav-account', 'settings-nav-subscriptions', 'settings-nav-usage',
  'settings-nav-general', 'settings-nav-data-import', 'settings-nav-interface', 'settings-nav-model', 'settings-nav-permissions', 'settings-nav-passwords',
  'settings-nav-sessions', 'settings-nav-devices', 'settings-nav-browser', 'settings-nav-files',
  'settings-nav-resource-monitor', 'settings-nav-help', 'settings-nav-about',
];
const nickname = '一个名称很长但仍能完整访问的验收账号';
const user: AuthUser = { id: 'settings-7333', nickname, gugu_number: 7333, email: 'settings@example.com' };
const teamUser: AuthUser = { ...user, accountKind: 'team_member' };
let harness: ReturnType<typeof createReactHarness>;
let previousTheme: string | undefined;
const batteryGuidanceMarker = 'gugu.android.chat-notifications.battery-guidance-v1';
let previousBatteryGuidance: string | null;
function NavHost() {
  const [section, setSection] = useState<ActiveSection>('general');
  return <SettingsNav user={user} sections={desktopSections} activeSection={section} onSelect={setSection} />;
}
const tier = (element: Element) => {
  const style = getComputedStyle(element);
  return [Number.parseFloat(style.fontSize), Number.parseFloat(style.lineHeight), style.fontWeight];
};
beforeEach(async () => {
  tourFixture.value = null;
  tourFixture.storage = null;
  tourFixture.phone = false;
  previousBatteryGuidance = localStorage.getItem(batteryGuidanceMarker);
  await page.viewport(1200, 900);
  await i18n.changeLanguage('zh-CN');
  // Production Vite supplies this build constant; keep the real About section in this test.
  vi.stubGlobal('__APP_VERSION__', 'test-version');
  previousTheme = document.documentElement.dataset.theme;
  document.documentElement.dataset.theme = 'light';
  harness = createReactHarness();
  harness.container.style.cssText = 'display:flex;width:216px;height:760px;';
});
afterEach(() => {
  harness.cleanup();
  if (previousBatteryGuidance === null) localStorage.removeItem(batteryGuidanceMarker);
  else localStorage.setItem(batteryGuidanceMarker, previousBatteryGuidance);
  vi.unstubAllGlobals();
  if (previousTheme) document.documentElement.dataset.theme = previousTheme;
  else delete document.documentElement.dataset.theme;
});

describe('settings navigation hierarchy and interaction (#7333)', () => {
  it.each([
    ['消息', <ChatListPanel mobile />, '[data-phone-root-list="chats"]'],
    ['我的', <SettingsPanel mobile inline />, '[data-testid="phone-settings-me"]'],
  ] as const)('U10: renders the real %s root title at 15/20/600', async (label, route, rootSelector) => {
    await page.viewport(347, 754);
    harness.container.style.cssText = 'position:fixed;inset:0;display:flex';
    harness.container.setAttribute('data-phone-shell', '');
    await renderWithAppProviders(harness, <LocalizationProvider>{route}</LocalizationProvider>, { auth: user, contacts: {}, chat: { chats: [], activeChatId: null } });
    const root = harness.container.querySelector(rootSelector)!;
    const title = root.querySelector('.gg-pane-header h2')!;
    await expect.element(page.getByRole('heading', { name: label, exact: true })).toBeVisible();
    expect(tier(title)).toEqual([15, 20, '600']);
  });

  it('the last Me row scrolls fully above the floating tab bar at 348×694', async () => {
    await page.viewport(348, 694);
    harness.container.style.cssText = 'position:fixed;inset:0;display:flex';
    harness.container.setAttribute('data-phone-shell', '');
    await renderWithAppProviders(harness, <SettingsPanel mobile inline />, { auth: user, contacts: {} });
    const list = harness.container.querySelector<HTMLElement>('.gg-settings-nav-scroll')!;
    const about = harness.container.querySelector<HTMLElement>('[data-testid="settings-nav-about"]')!;
    list.scrollTop = list.scrollHeight;
    // The tab bar sits 8px above the bottom edge (phone-look.css [data-phone-tabbar]); no safe-area inset in the browser.
    const style = getComputedStyle(harness.container);
    const tabBarTop = window.innerHeight - Number.parseFloat(style.getPropertyValue('--phone-nav-height')) - 8;
    expect(about.getBoundingClientRect().bottom).toBeLessThanOrEqual(tabBarTop);
  });

  it('returning from a phone settings detail keeps the list at its last visible section', async () => {
    await page.viewport(360, 568);
    harness.container.style.cssText = 'position:fixed;inset:0;display:flex';
    await renderWithAppProviders(harness, <SettingsPanel mobile inline />, { auth: user, contacts: {} });
    const list = () => harness.container.querySelector<HTMLElement>('.gg-settings-nav-scroll')!;
    const help = () => harness.container.querySelector<HTMLElement>('[data-testid="settings-nav-about"]')!;
    help().scrollIntoView({ block: 'center' });
    const before = list().scrollTop;
    expect(before).toBeGreaterThan(0);
    await userEvent.click(help());
    const detail = harness.container.querySelector<HTMLElement>('[data-role="detail"]')!;
    await userEvent.click(detail.querySelector<HTMLButtonElement>('button')!);
    await until('navigation shows the settings list again', () => !!help() && help().checkVisibility({ contentVisibilityAuto: true }));
    expect(list().scrollTop).toBe(before);
  });

  it('opens the real Me, Account and General settings at the D lane reference viewport', async () => {
    tourFixture.phone = true;
    localStorage.removeItem(batteryGuidanceMarker);
    harness.container.setAttribute('data-phone-shell', '');
    await page.viewport(348, 694);
    harness.container.style.cssText = 'position:fixed;inset:0;display:flex';
    const settingsUser = { ...user, nickname: 'settings-fixture', gugu_number: 104843, email: 'y@example.test' };
    const teamSettingsUser: AuthUser = { ...settingsUser, accountKind: 'team_member' };
    await renderWithAppProviders(harness, <TeamProvider user={teamSettingsUser}><SettingsPanel mobile inline /></TeamProvider>, {
      auth: teamSettingsUser,
      contacts: {},
    });
    const capture = async (id: string) => {
      if (!import.meta.env.VITE_PHONE_2694_D_CAPTURE) return;
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(resolve));
      expect([window.innerWidth, window.innerHeight]).toEqual([348, 694])
      await page.screenshot({ path: `__screenshots__/phone-2694-D/${id}.png`, animations: 'disabled' });
    };
    await expect.element(page.getByTestId('phone-settings-me')).toBeVisible();
    const me = page.getByTestId('phone-settings-me').element();
    expect(me.querySelector('.gg-settings-nav-header button')).toBeNull();
    expect(tier(me.querySelector('.gg-settings-nav-header .gg-pane-title')!).slice(0, 2)).toEqual([15, 20]);
    expect(getComputedStyle(me.querySelector('.gg-settings-nav-body')!).paddingInlineStart).toBe('16px');
    await expect.element(page.getByTestId('settings-nav-organization')).toBeVisible();
    await capture('F54');

    await renderWithAppProviders(harness, <UiPortalContainerProvider value={harness.container}>
      <SettingsPanel mobile inline />
    </UiPortalContainerProvider>, { auth: settingsUser, contacts: {} });
    await page.getByTestId('settings-nav-account').click();
    const account = page.getByTestId('phone-settings-account');
    await expect.element(account).toBeVisible();
    const name = account.element().querySelector<HTMLInputElement>('#settings-account-name')!;
    expect(name.value).toBe('settings-fixture');
    expect(name.getBoundingClientRect().width).toBeGreaterThan(290);
    expect(getComputedStyle(account.element().querySelector('.gg-settings-body')!).paddingInlineStart).toBe('20px');
    const accountBack = account.element().querySelector<HTMLButtonElement>('.gg-pane-header button')!;
    expect(Math.round(accountBack.getBoundingClientRect().width)).toBe(44);
    expect(tier(account.element().querySelector('.gg-pane-title')!).slice(0, 2)).toEqual([15, 20]);
    for (const id of ['settings-account-name', 'settings-account-bio']) {
      expect(tier(account.element().querySelector(`label[for="${id}"]`)!.closest('.gg-settings-row-title')!)).toEqual([15, 20, '600']);
    }
    await capture('F55');

    await userEvent.click(accountBack);
    const chatId = 'storage-fixture';
    tourFixture.storage = {
      total_bytes: 119_000_000, count: 30, expiring_7d_bytes: 826_000,
      classes: { temporary: { bytes: 32_000_000, count: 18 }, kept: { bytes: 87_000_000, count: 12 } },
      groups: [{ chat_id: chatId, name: '安卓体验', project: false, bytes: 32_000_000, count: 18 }],
      expiring: ['会话.png', '手机端走查.md', '草稿.md', '对照图.png', '键盘测试.txt'].map((name, index) => ({
        item_id: `file-${index}`, chat_id: chatId, expires_at: new Date(Date.now() + (index - 0.5) * 86_400_000).toISOString(),
        bytes: [16_000, 124_000, 41_000, 685_000, 16_000][index]!, class: 'temporary', file_name: name,
      })), machines: [], expiry: { large_file_bytes: 1_048_576, idle_seconds: 30 * 86_400 },
    };
    await page.getByTestId('settings-nav-files').click();
    const files = page.getByTestId('phone-settings-files');
    await expect.element(page.getByTestId('file-storage-total')).toBeVisible();
    await expect.element(page.getByTestId('file-storage-files')).toHaveTextContent('会话.png');
    await capture('F56');
    await page.getByTestId('file-storage-rules-open').click();
    const rules = page.getByTestId('file-storage-rules-sheet');
    await expect.element(rules).toBeVisible();
    await expect.element(rules).toHaveFocus();
    await expect.element(rules).toHaveTextContent('1 MB');
    await vi.waitFor(() => {
      const popup = rules.element();
      const rulesBox = popup.getBoundingClientRect();
      const header = popup.querySelector('.gg-phone-bottom-sheet-header')!;
      expect(header.querySelector('h2')?.id).toBe(popup.getAttribute('aria-labelledby'));
      const grip = header.querySelector('.gg-phone-sheet-drag-handle > span')!;
      const gripBox = grip.getBoundingClientRect();
      expect([gripBox.width, gripBox.height]).toEqual([36, 4]);
      expect(gripBox.top - (rulesBox.top + (popup as HTMLElement).clientTop)).toBeCloseTo(12, 0);
      const pixel = document.createElement('canvas').getContext('2d')!;
      pixel.fillStyle = '#fff';
      pixel.fillRect(0, 0, 1, 1);
      pixel.fillStyle = getComputedStyle(grip).backgroundColor;
      pixel.fillRect(0, 0, 1, 1);
      expect([...pixel.getImageData(0, 0, 1, 1).data]).toEqual([237, 237, 237, 255]);
      expect(harness.container.contains(popup)).toBe(false);
      expect([rulesBox.left, rulesBox.right]).toEqual([8, 340]);
      expect(rulesBox.bottom).toBeCloseTo(window.innerHeight - 8, 0);
      expect(popup.querySelector('p')!.getBoundingClientRect().bottom).toBeLessThan(rulesBox.bottom);
      const backdrop = popup.parentElement!.parentElement!.querySelector('.gg-sheet-backdrop')!;
      const bounds = backdrop.getBoundingClientRect();
      expect([bounds.left, bounds.top, bounds.right, bounds.bottom]).toEqual([0, 0, 348, 694]);
      expect(getComputedStyle(backdrop).backgroundColor).toBe('rgba(0, 0, 0, 0.16)');
    });
    await capture('F56-info');
    await page.getByTestId('file-storage-rules-close').click();
    await expect.element(rules).not.toBeInTheDocument();
    await userEvent.click(files.element().querySelector<HTMLButtonElement>('.gg-pane-header button')!);
    await page.getByTestId('settings-nav-general').click();
    const general = page.getByTestId('phone-settings-general');
    await expect.element(general).toBeVisible();
    const language = page.getByTestId('settings-language');
    await expect.element(language).toHaveAttribute('aria-haspopup', 'dialog');
    expect(tier(language.element()).slice(0, 2)).toEqual([12, 16]);
    const appearance = general.element().querySelector('.gg-phone-appearance [role="tab"][aria-selected="true"]')!;
    expect(getComputedStyle(appearance).backgroundColor).not.toBe(getComputedStyle(appearance).color);
    await capture('F57');
    const hints = page.getByTestId('settings-general-hints').element();
    hints.querySelector('.gg-settings-row')!.scrollIntoView({ block: 'start' });
    await expect.element(page.getByTestId('settings-notifications-blocked')).toBeVisible();
    const back = general.element().querySelector('[data-phone-page-back]')!;
    expect(getComputedStyle(back).borderTopWidth).toBe('0px');
    expect(back.getBoundingClientRect().width).toBe(44);
    expect(back.getBoundingClientRect().height).toBe(44);
    expect(back.querySelector('svg')!.getBoundingClientRect().width).toBe(20);
    expect(getComputedStyle(back, '::before').insetBlockStart).toBe('4px');
    expect(getComputedStyle(back, '::before').boxShadow).not.toBe('none');
    const banner = general.element().querySelector('.gg-phone-settings-test-notification .gg-settings-row-title')!;
    expect(banner.textContent).toBe(i18n.t('settings.general.notificationsTest', { ns: 'main' }));
    expect(banner.getBoundingClientRect().height).toBeGreaterThan(0);
    await expect.element(page.getByRole('button', {
      name: i18n.t('settings.general.notificationsAndroidBatteryAllow', { ns: 'main' }),
    })).toBeVisible();
    await capture('F58');
  });

  it('shows both expiry deadlines beside a long group at 150% phone text size', async () => {
    tourFixture.phone = true;
    harness.container.setAttribute('data-phone-shell', '');
    harness.container.style.cssText = 'position:fixed;inset:0;display:flex';
    await page.viewport(348, 694);
    const scaleStyle = document.documentElement.style;
    const previousScale = scaleStyle.getPropertyValue('--text-scale');
    const previousPriority = scaleStyle.getPropertyPriority('--text-scale');
    const groupId = 'long-group-fixture';
    const groupName = '一个非常长的群聊名称用来复现文件存储到期日期被省略的问题';
    const now = Date.now();
    tourFixture.storage = {
      total_bytes: 118_000_000, count: 2, expiring_7d_bytes: 118_000_000,
      classes: { temporary: { bytes: 118_000_000, count: 2 }, kept: { bytes: 0, count: 0 } },
      groups: [{ chat_id: groupId, name: groupName, project: false, bytes: 118_000_000, count: 2 }],
      expiring: [
        { item_id: 'today', chat_id: groupId, expires_at: new Date(now - 60_000).toISOString(),
          bytes: 1_000_000, class: 'temporary', file_name: '今天到期.png' },
        { item_id: 'five-days', chat_id: groupId, expires_at: new Date(now + 4.5 * 86_400_000).toISOString(),
          bytes: 117_000_000, class: 'temporary', file_name: '五天后到期.png' },
      ],
      machines: [], expiry: null,
    };
    try {
      scaleStyle.setProperty('--text-scale', '1.5');
      await renderWithAppProviders(harness, <SettingsPanel mobile inline />, {
        auth: { ...user, id: 'settings-7333-deadlines' }, contacts: {},
      });
      await page.getByTestId('settings-nav-files').click();
      const files = page.getByTestId('file-storage-files');
      await expect.element(files).toBeVisible();
      await document.fonts.ready;
      const rows = Array.from(files.element().querySelectorAll('[data-testid="file-storage-file"]'));
      expect(rows).toHaveLength(2);
      for (const [fileName, copy] of [
        ['今天到期.png', i18n.t('fileStorage.dashboard.today', { ns: 'settings' })],
        ['五天后到期.png', i18n.t('fileStorage.dashboard.daysLeft', { ns: 'settings', count: 5 })],
      ]) {
        const row = rows.find((file) => file.textContent?.includes(fileName))!;
        expect(row.querySelector('[data-field="group"]')?.textContent).toBe(groupName);
        const deadline = row.querySelector<HTMLElement>('[data-field="expires"]')!;
        expect(deadline.textContent).toBe(copy);
        const box = deadline.getBoundingClientRect();
        const rowBox = row.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(deadline);
        const lineBoxes = Array.from(range.getClientRects());
        expect(lineBoxes.length).toBeGreaterThan(0);
        expect(deadline.scrollWidth, copy).toBeLessThanOrEqual(deadline.clientWidth + 1);
        for (const line of lineBoxes) {
          expect(line.left, copy).toBeGreaterThanOrEqual(Math.max(box.left, rowBox.left, 0) - 1);
          expect(line.right, copy).toBeLessThanOrEqual(Math.min(box.right, rowBox.right, window.innerWidth) + 1);
        }
      }
    } finally {
      if (previousScale) scaleStyle.setProperty('--text-scale', previousScale, previousPriority);
      else scaleStyle.removeProperty('--text-scale');
    }
  });

  it.each([
    { side: 'right', align: 'start', x: 80, y: 80, width: 200, height: 700 },
    { side: 'left', align: 'end', x: 900, y: 80, width: 200, height: 700 },
    { side: 'bottom', align: 'start', x: 80, y: 100, width: 1000, height: 80 },
    { side: 'top', align: 'end', x: 80, y: 650, width: 1000, height: 80 },
  ] as const)('keeps the shared tour arrow clear of rounded corners for $side/$align on a large target', async (target) => {
    const anchor = { getBoundingClientRect: () => new DOMRect(target.x, target.y, target.width, target.height) };
    await renderWithAppProviders(harness, <TourBubble anchor={anchor} side={target.side} align={target.align}
      sideOffset={12} collisionPadding={12} initialFocus={false} finalFocus={false}
      testId="tour-corner-regression" buttonTestIdPrefix="tour-corner-regression"
      current={2} total={4} title="操作提示" body="目标很高或很宽，箭头仍应连在卡片的直边上。" onSkip={vi.fn()} onNext={vi.fn()} />);
    const card = document.querySelector<HTMLElement>('[data-testid="tour-corner-regression"]')!;
    const arrow = card.querySelector<HTMLElement>('.product-tour-arrow')!;
    await until('the tour is positioned and its transition is finished', () =>
      arrow.dataset.side === target.side && card.getBoundingClientRect().width > 0 &&
      card.getAnimations({ subtree: true }).every(animation => animation.playState === 'finished'));
    const bubble = card.getBoundingClientRect();
    const tip = arrow.getBoundingClientRect();
    const radius = Number.parseFloat(getComputedStyle(card).borderTopLeftRadius);
    expect(radius).toBeGreaterThan(0);
    const vertical = target.side === 'left' || target.side === 'right';
    // Measure the rotated arrow's real footprint, not its unrotated 12px layout box.
    expect(vertical ? tip.top - bubble.top : tip.left - bubble.left).toBeGreaterThanOrEqual(radius);
    expect(vertical ? bubble.bottom - tip.bottom : bubble.right - tip.right).toBeGreaterThanOrEqual(radius);
    const gap = target.side === 'right' ? bubble.left - anchor.getBoundingClientRect().right
      : target.side === 'left' ? anchor.getBoundingClientRect().left - bubble.right
      : target.side === 'bottom' ? bubble.top - anchor.getBoundingClientRect().bottom
      : anchor.getBoundingClientRect().top - bubble.bottom;
    expect(gap).toBeGreaterThanOrEqual(0);
  });

  it.each(['zh-CN', 'en-US'])('keeps the task prompt bubble off representative input bounds in %s', async (locale) => {
    await i18n.changeLanguage(locale);
    const input = new DOMRect(340, 540, 700, 180);
    const prompt = i18n.t('group.inside.task.body', { ns: 'productTour' });
    await renderWithAppProviders(harness, <TourBubble anchor={{ getBoundingClientRect: () => input }} side="top" align="start"
      sideOffset={16} collisionPadding={12} initialFocus={false} finalFocus={false}
      testId="tour-task-placement" buttonTestIdPrefix="tour-task-placement" current={4} total={6}
      title={i18n.t('group.inside.task.title', { ns: 'productTour' })} body={prompt} onSkip={vi.fn()} />);
    const card = document.querySelector<HTMLElement>('[data-testid="tour-task-placement"]')!;
    await until('the shared bubble has settled above its input', () => card.getBoundingClientRect().width > 0
      && card.getAnimations({ subtree: true }).every(animation => animation.playState === 'finished'));
    const bubble = card.getBoundingClientRect();
    expect(bubble.bottom).toBeLessThanOrEqual(input.top);
    expect(card.textContent).toContain(locale === 'en-US' ? 'README.md' : '说明.md');
    expect(card.querySelector('[data-testid="tour-task-placement-next"]')).toBeNull();
  });

  it('help in settings preserves resume progress and owns the only settings feedback entry', async () => {
    tourFixture.value = { step: 'task', status: 'skipped' };
    await renderWithAppProviders(harness, <SettingsPanel initialSection="help" onClose={vi.fn()} />, { auth: user, contacts: {} });
    const card = document.querySelector<HTMLElement>('[data-settings-modal-card]')!;
    await until('the help page shows the saved creation step', () => card.querySelector('[data-testid="help-tour-resume"]')?.textContent?.includes('4 / 6') === true);
    expect(card.querySelector('[data-testid="settings-nav-help"]')?.getAttribute('aria-current')).toBe('page');
    expect(card.querySelectorAll('[data-testid="about-feedback"]')).toHaveLength(1);
    if (import.meta.env.VITE_HELP_SETTINGS_CAPTURE === '1') {
      const dialog = card.closest<HTMLElement>('[role="dialog"]')!;
      await until('the help settings renderer is stable', () => dialog.getAnimations({ subtree: true }).every(animation => animation.playState === 'finished'));
      await page.screenshot({ element: dialog, path: '__screenshots__/help-settings/with-resume-and-feedback.png' });
    }
    await userEvent.click(card.querySelector<HTMLElement>('[data-testid="settings-nav-about"]')!);
    await until('About is selected after moving feedback', () => card.dataset.settingsSection === 'about');
    expect(card.querySelector('[data-testid="about-feedback"]')).toBeNull();
    await userEvent.click(card.querySelector<HTMLElement>('[data-testid="settings-nav-help"]')!);
    await until('returning to help retains the original resume step', () => card.querySelector('[data-testid="help-tour-resume"]')?.textContent?.includes('4 / 6') === true);
  });

  it.each([
    { hasTopic: false, showGroupInHelp: true, count: '4 / 6' },
    { hasTopic: true, showGroupInHelp: true, count: '4 / 6' },
    { hasTopic: false, showGroupInHelp: false, count: '4 / 6' },
  ])('Help and an actual resumed bubble agree on $count (group mounted in Help: $showGroupInHelp)', async ({ hasTopic, showGroupInHelp, count }) => {
    const chatId = '00000000-0000-4000-8000-000000007333';
    const progress = { step: 'task', status: 'skipped', chatId } satisfies ProductTourState;
    const group = <div data-chat-slot={chatId} style={{ position: 'fixed', left: 280, top: 500, width: 480 }}>
      <div data-chat-composer-host="" style={{ height: 50 }}>Chat composer target</div>
      {hasTopic && <div data-testid="topic-anchor-row" style={{ height: 20 }}>Topic target</div>}
      <div data-agent-creation-layer={chatId}>
        <div data-testid="group-agent-creation-composer" style={{ height: 70 }}>Task target</div>
      </div>
    </div>;
    tourFixture.value = progress;
    await renderWithAppProviders(harness, <>{showGroupInHelp && group}<SettingsPanel initialSection="help" onClose={vi.fn()} /></>, { auth: user, contacts: {} });
    const row = page.getByTestId('help-tour-resume');
    await expect.element(row).toHaveTextContent(count);
    await renderWithAppProviders(harness, <>{group}<ProductTour userId={user.id} steps={TOUR_STEPS} start={progress.step}
      chatId={chatId} replay onDone={vi.fn()} /></>, { auth: user, contacts: {} });
    await expect.element(page.getByTestId('product-tour-step-task')).toHaveTextContent(count);
  });

  it('subscriptions has one shell heading while its refresh action stays available', async () => {
    await renderWithAppProviders(harness, <SettingsPanel initialSection="subscriptions" onClose={vi.fn()} />, { auth: null, contacts: {} });
    const detail = document.querySelector<HTMLElement>('[data-settings-modal-card] [data-role="detail"]')!;
    await until('the real subscriptions content and refresh action loaded', () => detail.querySelector('[data-testid="subscriptions-refresh"]') !== null);
    expect(detail.querySelectorAll('h2')).toHaveLength(1);
    expect(detail.querySelector('h2')?.textContent).toBe(i18n.t('settings.nav.subscriptions', { ns: 'main' }));
    expect(detail.querySelector('[data-slot="page-title-row"]')).toBeNull();
    if (import.meta.env.VITE_SUBSCRIPTIONS_HEADER_CAPTURE === '1') {
      const dialog = detail.closest<HTMLElement>('[role="dialog"]')!;
      await until('the isolated renderer settings dialog is stable', () => dialog.getAnimations({ subtree: true }).every(animation => animation.playState === 'finished'));
      await page.screenshot({ element: dialog, path: '__screenshots__/subscriptions-single-heading/after-light.png' });
    }
  });

  it.each(['light', 'dark'])('the full desktop menu fits the normal dialog height with one restrained current item in %s', async (theme) => {
    document.documentElement.dataset.theme = theme;
    await renderWithAppProviders(harness, <NavHost />);
    const pane = harness.container.querySelector<HTMLElement>('[data-slot="pane"][data-role="nav"]')!;
    const scroll = pane.querySelector<HTMLElement>('.gg-settings-nav-scroll')!;
    const rows = pane.querySelectorAll<HTMLElement>('[data-testid^="settings-nav-"]');
    expect(pane.getBoundingClientRect().width).toBe(216);
    expect([...rows].map((row) => row.dataset.testid)).toEqual(personalDesktopRows);
    expect(pane.querySelector('[data-testid="settings-nav-permissions"]')?.textContent).toBe('本机控制');
    expect(pane.querySelector('[data-testid="settings-nav-passwords"]')?.textContent).toBe('密码');
    expect(pane.querySelector('[data-testid="settings-nav-activity"]')).toBeNull();
    expect(pane.querySelectorAll('[data-testid="settings-nav-usage"]')).toHaveLength(1);
    expect(pane.querySelector('[data-testid="settings-nav-resource-monitor"]')?.textContent).toBe('资源监视器');
    expect(scroll.clientHeight).toBeGreaterThan(600);
    expect(scroll.scrollHeight).toBeLessThanOrEqual(scroll.clientHeight + 1);
    expect(pane.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
    const current = pane.querySelector<HTMLElement>('[data-testid="settings-nav-general"]')!;
    const ordinary = pane.querySelector<HTMLElement>('[data-testid="settings-nav-browser"]')!;
    expect(current.getBoundingClientRect().height).toBe(32);
    expect(tier(current.querySelector('.gg-list-row-title')!)).toEqual([14, 20, '500']);
    expect(tier(ordinary.querySelector('.gg-list-row-title')!)).toEqual([14, 20, '400']);
    expect(ordinary.querySelector('svg')!.getBoundingClientRect().width).toBe(16);
    expect(getComputedStyle(current).backgroundColor).not.toBe(getComputedStyle(ordinary).backgroundColor);
    const identity = pane.querySelector<HTMLElement>('.gg-settings-identity')!;
    const name = identity.querySelector<HTMLElement>('.gg-settings-identity-name')!;
    expect(identity.getBoundingClientRect().height).toBeLessThanOrEqual(60);
    expect(tier(name)).toEqual([14, 20, '500']);
    expect(name.title).toBe(nickname);
    expect(name.clientWidth).toBeGreaterThan(80);
    expect(name.scrollWidth).toBeGreaterThan(name.clientWidth);
    expect(tier(identity.querySelector('.gg-settings-identity-id')!)).toEqual([12, 18, '400']);
  });

  it('keeps all desktop settings except Subscriptions for team accounts', async () => {
    await renderWithAppProviders(harness, <TeamProvider user={teamUser}><SettingsNav user={teamUser} sections={desktopSections}
      activeSection="usage" onSelect={vi.fn()} /></TeamProvider>);
    const rows = harness.container.querySelectorAll<HTMLElement>('[data-testid^="settings-nav-"]');
    expect([...rows].map((row) => row.dataset.testid)).toEqual(
      personalDesktopRows.filter((id) => id !== 'settings-nav-subscriptions'),
    );
    const usage = harness.container.querySelector<HTMLElement>('[data-testid="settings-nav-usage"]')!;
    expect(usage.getAttribute('aria-current')).toBe('page');
    harness.container.querySelector<HTMLElement>('[data-testid="settings-nav-account"]')!.focus();
    await userEvent.tab();
    expect(document.activeElement).toBe(usage);
  });

  it('puts Team after Account and hides Subscriptions on phones even when both are allowed', async () => {
    await page.viewport(412, 820);
    const onSelect = vi.fn();
    await renderWithAppProviders(harness, <TeamProvider user={teamUser}><SettingsNav mobile user={teamUser} sections={SETTINGS_SECTIONS}
      activeSection="organization" onSelect={onSelect} /></TeamProvider>);
    const rows = harness.container.querySelectorAll<HTMLElement>('[data-testid^="settings-nav-"]');
    expect([...rows].map((row) => row.dataset.testid)).toEqual(
      SETTINGS_SECTIONS.filter((section) => section !== 'subscriptions').map((section) => `settings-nav-${section}`),
    );
    const team = page.getByTestId('settings-nav-organization').element();
    expect(team.hasAttribute('aria-current')).toBe(false);
    harness.container.querySelector<HTMLElement>('[data-testid="settings-nav-account"]')!.focus();
    await userEvent.tab();
    expect(document.activeElement).toBe(team);
    await userEvent.keyboard('{Enter}');
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('organization');
  });

  it('the real navigation responds to keyboard and copy keeps the original number', async () => {
    const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    await renderWithAppProviders(harness, <NavHost />);
    const account = harness.container.querySelector<HTMLElement>('[data-testid="settings-nav-account"]')!;
    account.focus();
    await userEvent.keyboard('{Enter}');
    await until('Enter changes the active section', () => account.getAttribute('aria-current') === 'page');
    await userEvent.tab();
    const subscriptions = harness.container.querySelector<HTMLElement>('[data-testid="settings-nav-subscriptions"]')!;
    expect(document.activeElement).toBe(subscriptions);
    expect(subscriptions.matches(':focus-visible')).toBe(true);
    expect(getComputedStyle(subscriptions).outlineStyle).toBe('solid');
    await userEvent.keyboard(' ');
    await until('Space changes the active section', () => subscriptions.getAttribute('aria-current') === 'page');
    expect(account.hasAttribute('aria-current')).toBe(false);
    await userEvent.tab();
    const usage = harness.container.querySelector<HTMLElement>('[data-testid="settings-nav-usage"]')!;
    expect(document.activeElement).toBe(usage);
    await userEvent.keyboard('{Enter}');
    await until('Enter opens Usage after Subscriptions', () => usage.getAttribute('aria-current') === 'page');
    const browser = harness.container.querySelector<HTMLElement>('[data-testid="settings-nav-browser"]')!;
    browser.focus();
    await userEvent.tab();
    const files = harness.container.querySelector<HTMLElement>('[data-testid="settings-nav-files"]')!;
    expect(document.activeElement).toBe(files);
    await userEvent.keyboard('{Enter}');
    await until('Enter opens File storage after Browser in Work', () => files.getAttribute('aria-current') === 'page');
    await page.getByRole('button', { name: i18n.t('actions.copy'), exact: true }).click();
    expect(copy).toHaveBeenCalledExactlyOnceWith('7333');
  });

  it('the phone Me list retains full-sized rows, its back action and unselected navigation', async () => {
    await page.viewport(412, 820);
    harness.container.style.width = '412px';
    const onSelect = vi.fn();
    const onBack = vi.fn();
    await renderWithAppProviders(harness, <SettingsNav user={user} sections={['account', 'general', 'about']} activeSection="general" mobile onSelect={onSelect} onBack={onBack} />);
    const rows = harness.container.querySelectorAll<HTMLElement>('[data-testid^="settings-nav-"]');
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
      expect(row.hasAttribute('aria-current')).toBe(false);
    }
    await page.getByRole('button', { name: i18n.t('settings.nav.general', { ns: 'main' }), exact: true }).click();
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('general');
    await page.getByRole('button', { name: i18n.t('settings.back', { ns: 'main' }), exact: true }).click();
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it.each(['navigation', 'deep-link'] as const)('opens the unchanged file-storage page directly through %s', async (entry) => {
    await renderWithAppProviders(harness, <SettingsPanel initialSection={entry === 'deep-link' ? 'files' : 'general'} onClose={vi.fn()} />, { auth: user, contacts: {} });
    const card = document.querySelector<HTMLElement>('[data-settings-modal-card]')!;
    const files = card.querySelector<HTMLElement>('[data-testid="settings-nav-files"]')!;
    if (entry === 'navigation') await userEvent.click(files);
    await until('existing FileStorageSection loaded directly', () => card.querySelector('[data-testid="settings-file-storage"]') !== null);
    expect(card.dataset.settingsSection).toBe('files');
    expect(files.getAttribute('aria-current')).toBe('page');
    const detail = card.querySelector<HTMLElement>('[data-role="detail"]')!;
    expect(detail.querySelector('[data-slot="pane-header"] h2')?.textContent).toBe(i18n.t('settings.nav.files', { ns: 'main' }));
    expect(detail.querySelector('#settings-kept-retention')).not.toBeNull();
    expect(detail.querySelector('[data-slot="pane-header"]')?.textContent).not.toContain(i18n.t('settings.nav.devices', { ns: 'main' }));
    expect(detail.querySelector(`[aria-label="${i18n.t('settings.back', { ns: 'main' })}"]`)).toBeNull();
    await userEvent.click(card.querySelector<HTMLElement>('[data-testid="settings-nav-devices"]')!);
    await until('Devices opens without the old subpage', () => card.dataset.settingsSection === 'devices');
    expect(card.querySelector('[data-testid="settings-file-storage-entry"]')).toBeNull();
    expect(card.querySelector('[data-testid="settings-file-storage"]')).toBeNull();
  });

  it.each([1200, 900])('the real settings panel aligns every page heading with its reading column at %ipx', async (width) => {
    await page.viewport(width, 900);
    await renderWithAppProviders(harness, <SettingsPanel initialSection="general" onClose={vi.fn()} />, { auth: null, contacts: {} });
    const detail = document.querySelector<HTMLElement>('[data-settings-modal-card] [data-role="detail"]')!;
    const dialog = detail.closest<HTMLElement>('[role="dialog"]')!;
    await until('the real settings dialog finished entering', () => dialog.getAnimations({ subtree: true }).every((animation) => animation.playState === 'finished'));
    const verify = () => {
      const title = detail.querySelector<HTMLElement>('[data-slot="pane-header"] h2')!;
      // A session-page section sits in a display: contents wrapper; its own element is the column.
      const column = detail.querySelector<HTMLElement>('.gg-settings-body [data-session-settings-section]') ?? detail.querySelector<HTMLElement>('.gg-settings-body > *')!;
      expect(detail.getBoundingClientRect().width).toBeGreaterThan(550);
      expect(column.getBoundingClientRect().width).toBeGreaterThan(500);
      expect(column.getBoundingClientRect().width).toBeLessThanOrEqual(720);
      expect(title.getBoundingClientRect().left).toBeCloseTo(column.getBoundingClientRect().left, 0);
      expect(tier(title)).toEqual([20, 28, '600']);
    };
    verify();
    await page.getByRole('button', { name: i18n.t('settings.nav.about', { ns: 'main' }), exact: true }).click();
    await until('About opens in the same dialog', () => !detail.isConnected || document.querySelector('[data-settings-modal-card]')?.getAttribute('data-settings-section') === 'about');
    expect(detail.isConnected, 'navigating to About must not unmount the settings panel').toBe(true);
    verify();
    await page.getByRole('button', { name: i18n.t('settings.nav.subscriptions', { ns: 'main' }), exact: true }).click();
    await until('Subscriptions (drawn by the session page) opens in the same dialog', () => detail.querySelector('[data-session-settings-section="subscriptions"] [data-testid="subscriptions-refresh"]') !== null);
    verify();
    expect(document.querySelectorAll('[data-settings-modal-card]')).toHaveLength(1);
  });
});

it('opens feedback directly from mobile without changing desktop Help & tour', async () => {
  const select = vi.fn();
  const feedback = vi.fn();
  window.addEventListener(UI_EVENTS.sessionpageOpenFeedback, feedback);
  try {
    const draw = async (mobile: boolean) => {
      await renderWithAppProviders(harness, <SettingsNav user={user} sections={desktopSections} activeSection="general" onSelect={select} mobile={mobile} />, { auth: user });
    };
    await draw(true);
    const row = page.getByTestId('settings-nav-help');
    await expect.element(row).toHaveTextContent('问题反馈');
    await row.click();
    expect(feedback).toHaveBeenCalledTimes(1);
    expect(select).not.toHaveBeenCalled();
    await draw(false);
    await row.click();
    expect(select).toHaveBeenCalledWith('help');
    expect(feedback).toHaveBeenCalledTimes(1);
  } finally {
    window.removeEventListener(UI_EVENTS.sessionpageOpenFeedback, feedback);
  }
});
