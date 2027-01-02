import { PersonalResources } from '@/components/usage/PersonalResources';
import type { ResourceItem } from '@/lib/usage/resources';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { QueryClientProvider } from '@tanstack/react-query';
import { createReactHarness, renderWithAppProviders, device } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import { AccountSection } from '@/components/settings/AccountSection';
import { GeneralSection } from '@/components/settings/GeneralSection';
import { UsageSection } from '@/components/usage/UsageSection';
import { Pane, PaneHeader } from '@/components/ui/Pane';
import { DevicesContext } from '@/store/devicesContext';
import { queryClient } from '@/lib/replica';
import { i18n, setLocalePreference } from '@/i18n';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import '@/i18n/registerMainCatalog';
import '@/i18n/registerSettingsCatalog';
import '@/styles/tokens.css';
import '@renderer/index.css';
import '@/mobile/phone-shell.css';
import '@/mobile/phone-look.css';
import '@renderer/lib/stores/app-state';

// The phone's settings pages at a phone's width: a row's description keeps the row's width, the profile fields share one
// width, and the usage page picks its device with the picker the Installed page uses.
const state = vi.hoisted(() => ({ os: 'android' as 'android' | 'desktop', usageReads: [] as (string | null)[] }));
vi.mock('@/platform', async original => {
  const actual = await original<typeof import('@/platform')>();
  const { capacitorPlatform: android } = await import('@/platform/capacitor');
  return { ...actual, platform: new Proxy(actual.platform, { get(target, key) {
    if (key === 'kind') return state.os === 'desktop' ? 'electron' : 'capacitor';
    if (key === 'capabilities') return state.os === 'android' ? android.capabilities : target.capabilities;
    return Reflect.get(target, key);
  } }) };
});
vi.mock('@gugu/core/cloud/config', async original => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }));
vi.mock('@/lib/session/appLinks', async original => ({ ...(await original<object>()), canPurchaseHere: () => true }));
vi.mock('@/lib/firstRun', async original => ({ ...(await original<object>()), readOccupation: async () => null, writeOccupation: vi.fn() }));
vi.mock('@/lib/ownSettings', async original => {
  const { replica } = await import('@/lib/replica');
  return { ...(await original<object>()), ownSettings: replica({ name: 'ownSettings', scope: 'account', read: async () => ({}) }) };
});
vi.mock('@/lib/billing/useSpendingPower', async original => ({ ...(await original<object>()),
  useSpendingPower: () => ({
    state: 'value', membershipError: null, balanceError: null, windowsError: null, creditVersion: '1', balance: 250, activityRevision: 0,
    membership: { planId: 'pro', tier: 'pro', monthlyPriceCny: 0, periodCredits: 600, periodHours: 720, expiresAt: new Date('2027-10-05T00:00:00Z'), balanceCredits: 250, topupCreditsPerCny: 1 },
    power: { spendable: 740, periodCredits: 490, walletCredits: 250, held: 0, blockedBy: null, recoversAt: new Date('2027-01-08T00:00:00Z') },
    windows: { plan_id: 'pro', period_credits: 600, period_used: 110, period_started_at: '2026-12-08T00:00:00Z', period_ends_at: '2027-01-08T00:00:00Z', outstanding_credits: 0, credits_per_usd: null },
  }),
}));
vi.mock('@/lib/usage/cloud', async original => ({ ...(await original<object>()),
  fetchUsageDevices: async () => ['d-studio', 'd-laptop', 'd-removed'].map(deviceId => ({ deviceId })),
  fetchCreditDays: async () => [],
  fetchUsageDays: async (_from: string, _to: string, deviceId: string | null) => { state.usageReads.push(deviceId); return []; },
}));
vi.mock('@/lib/usage/sync', async original => ({ ...(await original<object>()), canSyncLocalUsage: () => false }));

const user = { id: 'phone-settings-narrow', nickname: '验收账号', email: 'narrow@example.com', bio: '' };
const devices = [
  device('d-studio', [], { label: 'Studio Workstation', platform: 'linux' }),
  device('d-laptop', [], { label: 'Travel Laptop', platform: 'darwin', is_online: false, status: 'offline', last_seen_at: new Date(Date.now() - 3_600_000).toISOString() }),
];
const devicesStore = { devices, loading: false, error: null, refresh: async () => {}, rename: async () => {}, remove: async () => {}, listBoundAgents: async () => [] };

let harness: ReturnType<typeof createReactHarness>;
beforeEach(() => { state.usageReads = []; harness = createReactHarness(); });
afterEach(() => { harness.cleanup(); document.documentElement.removeAttribute('data-phone-root'); });

async function mount(width: number, lang: 'zh-CN' | 'en-US', node: ReactNode) {
  const mobile = width < 720;
  state.os = mobile ? 'android' : 'desktop';
  await page.viewport(width, 844);
  setLocalePreference(lang); await i18n.changeLanguage(lang);
  document.documentElement.dataset.theme = 'light';
  // What MainLayout puts on the phone shell's root and on <html>.
  harness.container.style.cssText = `display:flex;width:${width}px;height:844px;`;
  harness.container.toggleAttribute('data-phone-shell', mobile);
  document.documentElement.toggleAttribute('data-phone-root', mobile);
  await renderWithAppProviders(harness, <QueryClientProvider client={queryClient}><SessionLocalizationProvider>
    <DevicesContext.Provider value={devicesStore}>
      <Pane paneRole="detail" mobile={mobile} className="gg-settings-detail">
        <PaneHeader mobile={mobile} title="settings" />
        <div className="gg-settings-body">{node}</div>
      </Pane>
    </DevicesContext.Provider>
  </SessionLocalizationProvider></QueryClientProvider>, { auth: user, contacts: {} });
}
const box = (element: Element) => element.getBoundingClientRect();
const rowOf = (selector: string) => harness.container.querySelector(selector)!.closest<HTMLElement>('.gg-settings-row')!;
/** The row's description spans the row, and its control starts on a line of its own under it. */
function expectStacked(row: HTMLElement) {
  const description = row.querySelector('.gg-settings-row-description')!;
  const control = row.querySelector('.gg-settings-row-control')!;
  expect(box(description).right).toBeCloseTo(box(row).right, 0);
  expect(box(control).top).toBeGreaterThanOrEqual(box(description).bottom);
}

/** The control sits beside the description, which still has a readable width (10rem). */
function expectBeside(row: HTMLElement) {
  const description = row.querySelector('.gg-settings-row-description')!;
  const control = row.querySelector('.gg-settings-row-control')!;
  expect(box(control).top).toBeLessThan(box(description).bottom);
  expect(box(control).left).toBeGreaterThanOrEqual(box(description).right);
  expect(box(description).width).toBeGreaterThanOrEqual(160);
}

// F55/F57: short setting values sit beside the title, without overlapping it.
function expectTrailingSettingControl(row: HTMLElement) {
  const title = box(row.querySelector('.gg-settings-row-title')!);
  const control = box(row.querySelector('.gg-settings-row-control')!);
  expect(control.left).toBeGreaterThanOrEqual(title.right);
  expect(control.top).toBeLessThan(title.bottom);
  expect(control.bottom).toBeGreaterThan(title.top);
  expect(control.right).toBeCloseTo(box(row).right, 0);
  return control;
}

it.each([[360, 'en-US'], [390, 'en-US'], [360, 'zh-CN']] as const)('at %ipx in %s the voice input language is described across the row', async (width, lang) => {
  await mount(width, lang, <GeneralSection />);
  const voice = rowOf('#settings-voice-input-language');
  const control = expectTrailingSettingControl(voice);
  const description = box(voice.querySelector('.gg-settings-row-description')!);
  expect(description.right).toBeCloseTo(box(voice).right, 0);
  expect(description.top).toBeGreaterThanOrEqual(control.bottom);
  // The short rows keep their control beside the title.
  const language = rowOf('#settings-language');
  expect(box(language.querySelector('.gg-settings-row-control')!).top).toBeLessThan(box(language.querySelector('.gg-settings-row-title')!).bottom);
});

it.each([[360, 'en-US'], [360, 'zh-CN'], [390, 'zh-CN']] as const)('at %ipx in %s the account page keeps its descriptions readable and aligns its profile fields', async (width, lang) => {
  await mount(width, lang, <AccountSection mobile user={user as never} updateUser={vi.fn()} logout={vi.fn()} />);
  const leading = page.getByTestId('account-open-profile').element().querySelector('.gg-settings-row-leading')!;
  expect(leading.querySelector('[data-avatar-empty]')).toBeNull();
  expect(leading.querySelector('[data-face=human] svg')).not.toBeNull();
  expect(harness.container.querySelector('#settings-account-name')).toBeNull();
  expect(harness.container.querySelector('[data-testid="resource-usage"]')).toBeNull();
  await expect.element(page.getByTestId('subscription-credits-balance')).toBeVisible();
  await expect.element(page.getByTestId('account-open-usage')).toBeVisible();
  expect(harness.container.querySelector('[data-testid=subscription-wallet]')).toBeNull();
  const home = page.getByTestId('settings-account').element();
  expect(home.scrollWidth).toBeLessThanOrEqual(home.clientWidth + 1);
  const subscription = rowOf('[data-testid="subscription-row-gugu"] .subscription-gugu-icon');
  if (lang === 'en-US') expectStacked(subscription);
  else expectBeside(subscription);
  await page.getByTestId('account-open-profile').click();
  await until('occupation resolves', () => harness.container.querySelector('#settings-account-occupation') !== null);
  // F55 keeps occupation as a trailing picker; only the text-entry fields are full-width.
  const occupation = rowOf('#settings-account-occupation');
  expectTrailingSettingControl(occupation);
  expect(occupation.querySelector('#settings-account-occupation')!.tagName).toBe('BUTTON');
  // A press in the empty middle of the row is a press on the choice.
  const area = box(occupation);
  expect(document.elementFromPoint(area.left + area.width / 2, area.top + area.height / 2)?.id).toBe('settings-account-occupation');
  const fields = ['#settings-account-name', '#settings-account-bio'].map(id => box(harness.container.querySelector(id)!));
  for (const field of fields) {
    expect(field.left).toBeCloseTo(fields[0].left, 0);
    expect(field.right).toBeCloseTo(fields[0].right, 0);
  }
  // Save ends where the fields end.
  const save = harness.container.querySelector('.gg-settings-actions button')!;
  expect(box(save).right).toBeCloseTo(fields[0].right, 0);
  expect(box(save).width).toBeLessThan(120);
});

it('the phone usage page picks its device with the machine picker', async () => {
  await mount(360, 'zh-CN', <UsageSection />);
  await until('device filter', () => harness.container.querySelector('[data-testid="usage-device-filter"]') !== null);
  const trigger = harness.container.querySelector<HTMLElement>('[data-testid="usage-device-filter"]')!;
  expect(trigger.tagName).toBe('BUTTON');
  expect(trigger.textContent).toContain('所有设备');
  await page.elementLocator(trigger).click();
  await until('menu opens', () => document.querySelector('[data-device-id="d-laptop"]') !== null);
  // Every device with usage on record is listed: an offline one and one no longer on the account too.
  expect(document.querySelector('[data-device-id="d-removed"]')!.textContent).toContain('已移除的设备');
  const laptop = document.querySelector<HTMLElement>('[data-device-id="d-laptop"]')!;
  expect(laptop.getAttribute('data-disabled')).toBeNull();
  // A machine's state is a line under its name: an offline machine's name is whole.
  const name = laptop.querySelector<HTMLElement>('[title="Travel Laptop"]')!;
  expect(name.scrollWidth).toBeLessThanOrEqual(name.clientWidth);
  expect(box(laptop.querySelector('[data-slot="machine-meta"]')!).top).toBeGreaterThanOrEqual(box(name).bottom - 1);
  await page.elementLocator(document.querySelector<HTMLElement>('[data-device-id="d-laptop"]')!).click();
  await until('reads that device', () => state.usageReads.includes('d-laptop'));
  expect(harness.container.querySelector('[data-testid="usage-device-filter"]')!.textContent).toContain('Travel Laptop');
  await page.elementLocator(harness.container.querySelector<HTMLElement>('[data-testid="usage-device-filter"]')!).click();
  await until('menu opens', () => document.querySelector('[data-device-id="usage-all-devices"]') !== null);
  state.usageReads = [];
  await page.elementLocator(document.querySelector<HTMLElement>('[data-device-id="usage-all-devices"]')!).click();
  await until('back to all devices', () => harness.container.querySelector('[data-testid="usage-device-filter"]')!.textContent!.includes('所有设备'));
});

it('the desktop usage page keeps its select', async () => {
  await mount(1100, 'zh-CN', <UsageSection />);
  await until('device filter', () => harness.container.querySelector('[data-testid="usage-device-filter"]') !== null);
  await page.getByRole('combobox', { name: '设备', exact: true }).click();
  await expect.element(page.getByRole('option', { name: 'Travel Laptop' })).toBeVisible();
  expect(page.getByRole('option').elements().map(option => option.textContent)).toEqual(['所有设备', 'Studio Workstation', 'Travel Laptop', '已移除的设备']);
});

it('opens the resource and credit details directly from a capacity warning', async () => {
  const { requestLimitsReveal } = await import('@/lib/usage/limitsReveal');
  requestLimitsReveal();
  await mount(390, 'zh-CN', <AccountSection mobile user={user as never} updateUser={vi.fn()} logout={vi.fn()} />);
  await expect.element(page.getByTestId('subscription-wallet')).toBeVisible();
  await expect.element(page.getByTestId('resource-usage')).toBeInTheDocument();
  expect(harness.container.querySelector('[data-testid=account-open-profile]')).toBeNull();
});

it.each([390, 960])('keeps actionable resource notices and removes routine explanations only on phones at %ipx', async width => {
  const meter = (key: string, used: number, limit: number): ResourceItem => ({
    key, label: key, unit: 'count', used, limit, reserved: 0, shared: false, observe_only: false,
    overage: 0, resets_at: null, warning: false, message: null,
  });
  const items = [
    meter('agent_total', 5, 10), meter('groups_per_user', 9, 10), meter('tunnels', 1, 1),
    meter('cloud_computers', 0, 0), meter('devices', 4, 5), meter('friends', 12, 10),
    { ...meter('download_bytes', 5, 100), resets_at: '2027-02-01T00:00:00Z' },
  ];
  await mount(width, 'zh-CN', <PersonalResources data={{ group_id: null, evaluated_at: '2027-01-01T00:00:00Z', expires_at: null, items }} />);
  const note = (key: string) => harness.container.querySelector(`[data-resource="${key}"] .gg-resource-note`);
  for (const key of ['agent_total', 'groups_per_user', 'tunnels', 'cloud_computers']) {
    expect(Boolean(note(key))).toBe(width === 960);
  }
  expect(note('download_bytes')?.textContent).toContain('重置');
  expect(note('devices')?.querySelector('button')).toBeTruthy();
  expect(note('friends')?.textContent).toContain('2');
});
