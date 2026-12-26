/**
 * My menu when it is longer than the window (@@@me-menu-flat): my credits and 设置 stay in sight at its top, at least one
 * row of the rest shows under them and scrolls, and the accounts at its foot can be reached.
 */
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import type { ManagedMenu } from '@gugu/edition-api/contract/renderer';
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { i18n } from '@/i18n';
import { MeHost } from '@/components/me/MeMenu';
import { ME_SLOT_PREFIX } from '@/components/me/MeSlot';
import { installShellSlots, readShellSlots } from '@/lib/shellSlots';
import '@/styles/tokens.css';
import '@renderer/index.css';

const seen = vi.hoisted(() => ({
  apps: [] as { extensionId: string; name: string; kind: string; iconDataUrl: null }[],
  spaces: [] as { accountId: string; email: string; space: { kind: 'personal' | 'organization'; name: string | null } }[],
  menu: null as null | ManagedMenu,
}));
vi.mock('@renderer/features/apps/installed-apps', async (original) => ({
  ...(await original<object>()),
  useInstalledApps: () => ({ state: 'value', value: { dockedApps: seen.apps, manifestFor: () => null, isEnabled: () => false, quit: [], allTabContributions: [] } }),
}));
vi.mock('@/platform', async (original) => {
  const actual = await original<typeof import('@/platform')>();
  return { ...actual, platform: { ...actual.platform, openPageSignIn: async () => null, describePageSignIn: async () => {}, listPageSignIns: async () => seen.spaces } };
});
vi.mock('@gugu/edition/renderer', async (original) => {
  const { edition } = await original<typeof import('@gugu/edition/renderer')>();
  return { edition: { ...edition, me: { ...edition.me, useMenu: () => seen.menu, useJoinOptions: () => ({ label: '创建或加入团队', rows: [] }) } } };
});

installShellSlots();
const SLOT = `${ME_SLOT_PREFIX}test`;
const slot = document.createElement('div');
slot.style.cssText = 'position:fixed;left:12px;bottom:12px';
let harness: ReturnType<typeof createReactHarness>;
beforeEach(async () => { await i18n.changeLanguage('zh-CN'); document.body.append(slot); harness = createReactHarness(); });
afterEach(async () => { await act(async () => readShellSlots()!.setSlot(SLOT, null)); harness.cleanup(); slot.remove(); });

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
async function open() {
  await renderWithAppProviders(harness, <MeHost onTabChange={() => {}} pendingContactsCount={0} />, { auth: { id: 'me', nickname: 'me' } });
  await act(async () => readShellSlots()!.setSlot(SLOT, slot, 'rail'));
  await userEvent.click(byTestId('me-menu-trigger'));
  await expect.element(page.getByTestId('me-menu')).toBeVisible();
  await vi.waitFor(() => expect(document.querySelectorAll('[data-testid="me-space"]')).toHaveLength(seen.spaces.length - 1));
  await vi.waitFor(() => expect(byTestId('me-menu').getAnimations()).toHaveLength(0));
}

it.each([800, 300])('in a %i high window: 设置 stays, a row shows under it, the last account is reached', async (height) => {
  await page.viewport(700, height);
  seen.apps = Array.from({ length: 14 }, (_, index) => ({ extensionId: `app.${index}`, name: `App ${index}`, kind: `k${index}`, iconDataUrl: null }));
  seen.spaces = [{ accountId: 'me', email: 'me@example.test', space: { kind: 'personal', name: null } },
    ...['咕咕科技', '星河研究院', '北风', '论文会'].map((name, index) => ({ accountId: `t${index}`, email: `${index}@team.test`, space: { kind: 'organization' as const, name } }))];
  seen.menu = { label: '团队积分', balance: '1,236', note: '本月 12 / 50', openUsage: () => {}, entry: { label: '团队', open: () => {} } };
  await open();

  const menu = byTestId('me-menu'), box = menu.getBoundingClientRect();
  expect(box.top).toBeGreaterThanOrEqual(0);
  expect(menu.scrollHeight, 'it scrolls').toBeGreaterThan(menu.clientHeight);
  const settings = byTestId('sidebar-settings-nav'), top = settings.getBoundingClientRect().top;
  const contacts = byTestId('sidebar-contacts-nav').getBoundingClientRect();
  expect(contacts.bottom, 'a whole row of the rest shows').toBeLessThanOrEqual(box.bottom);

  await act(async () => { menu.scrollTop = menu.scrollHeight; });
  expect(settings.getBoundingClientRect().top).toBeCloseTo(top, 0);
  expect(document.elementFromPoint(settings.getBoundingClientRect().left + 60, top + 20)!.closest('button'), 'nothing covers it').toBe(settings);
  const last = [...document.querySelectorAll<HTMLElement>('[data-testid="me-space"]')].at(-1)!.getBoundingClientRect();
  expect(last.top).toBeGreaterThan(settings.getBoundingClientRect().bottom);
  expect(last.bottom).toBeLessThanOrEqual(box.bottom);
});
