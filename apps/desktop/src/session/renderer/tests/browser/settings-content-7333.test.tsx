import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import { AccountSection } from '@/components/settings/AccountSection';
import { writeOccupation } from '@/lib/firstRun';
import { Pane, PaneHeader } from '@/components/ui/Pane';
import { i18n } from '@/i18n';
import '@/i18n/registerMainCatalog';
import '@/i18n/registerSettingsCatalog';
import '@/styles/tokens.css';

vi.mock('@gugu/core/cloud/config', async (original) => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }));
vi.mock('@/lib/firstRun', async (original) => ({ ...(await original<object>()), readOccupation: async () => null, writeOccupation: vi.fn() }));
// The account's own settings row (occupation is a key of it): nothing set yet.
vi.mock('@/lib/ownSettings', async (original) => {
  const { replica } = await import('@/lib/replica');
  return { ...(await original<object>()), ownSettings: replica({ name: 'ownSettings', scope: 'account', read: async () => ({}) }) };
});
const { nicknameUpdate } = vi.hoisted(() => ({ nicknameUpdate: vi.fn(async () => ({ success: true })) }));
vi.mock('@/lib/auth', async (original) => {
  const actual = await original<typeof import('@/lib/auth')>();
  return { ...actual, authService: { ...actual.authService, updateNickname: nicknameUpdate } };
});
vi.mock('@/session/renderer/lib/ipc', async (original) => ({ ...(await original<object>()), invokeOnMachine: async () => ({ ok: true }) }));

const user = { id: 'settings-content-user', nickname: '验收账号', email: 'settings@example.com', bio: '' };
let harness: ReturnType<typeof createReactHarness>;
function Frame({ children, mobile = false }: { children: ReactNode; mobile?: boolean }) {
  return <Pane paneRole="detail" mobile={mobile} className="gg-settings-detail">
    <PaneHeader title="资料" />
    <div className="gg-settings-body">{children}</div>
  </Pane>;
}
beforeEach(async () => {
  await page.viewport(1100, 900);
  await i18n.changeLanguage('zh-CN');
  document.documentElement.dataset.theme = 'light';
  nicknameUpdate.mockClear();
  vi.mocked(writeOccupation).mockClear();
  harness = createReactHarness();
  harness.container.style.cssText = 'display:flex;width:800px;height:760px;';
});
afterEach(() => { harness.cleanup(); delete document.documentElement.dataset.theme; });


it.each([[800, 'light'], [480, 'dark']] as const)('flat account groups at %ipx in %s retain the editor layout and explicit save', async (width, theme) => {
  document.documentElement.dataset.theme = theme;
  harness.container.style.width = `${width}px`;
  const update = vi.fn();
  await renderWithAppProviders(harness, <Frame><AccountSection user={user} updateUser={update} logout={vi.fn()} /></Frame>, { auth: user });
  const name = harness.container.querySelector<HTMLInputElement>('#settings-account-name')!;
  const bio = harness.container.querySelector<HTMLInputElement>('#settings-account-bio')!;
  await until('occupation resolves', () => harness.container.querySelector('#settings-account-occupation') !== null);
  const editor = harness.container.querySelector<HTMLElement>('[data-settings-group="editor"]')!;
  expect(editor.getBoundingClientRect().width).toBeGreaterThan(400);
  expect(name.getBoundingClientRect().width).toBeGreaterThan(width === 800 ? 250 : 350);
  expect(name.getBoundingClientRect().right).toBeLessThanOrEqual(editor.getBoundingClientRect().right);
  const label = harness.container.querySelector<HTMLElement>('label[for="settings-account-name"]')!;
  expect(label.getBoundingClientRect().bottom).toBeLessThan(name.getBoundingClientRect().top);
  const occupation = harness.container.querySelector<HTMLElement>('#settings-account-occupation')!;
  // Name and Occupation share the first row. Bio spans the editor. Narrow layouts use one column.
  if (width === 800) {
    expect(occupation.getBoundingClientRect().top).toBeCloseTo(name.getBoundingClientRect().top, 0);
    expect(bio.getBoundingClientRect().width).toBeGreaterThan(name.getBoundingClientRect().width * 1.8);
  } else {
    expect(occupation.getBoundingClientRect().top).toBeGreaterThan(name.getBoundingClientRect().top);
  }
  expect(bio.getBoundingClientRect().top).toBeGreaterThan(occupation.getBoundingClientRect().bottom);
  expect(occupation.closest<HTMLElement>('.gg-settings-row')!.querySelector('.gg-settings-row-description')).toBeNull();
  // Save is the editor's last row.
  expect(editor.contains(page.getByRole('button', { name: '保存', exact: true }).element())).toBe(true);
  await userEvent.fill(name, '新名字');
  expect(nicknameUpdate).not.toHaveBeenCalled();
  await page.getByRole('button', { name: '保存', exact: true }).click();
  expect(nicknameUpdate).toHaveBeenCalledExactlyOnceWith(user.id, '新名字');
  expect(update).toHaveBeenCalledTimes(1);
  const danger = harness.container.querySelector<HTMLElement>('[data-settings-group="danger"]')!;
  expect(danger.getBoundingClientRect().top).toBeGreaterThan(editor.getBoundingClientRect().bottom);
  for (const group of [editor, danger]) {
    const style = getComputedStyle(group.querySelector('.gg-settings-card')!);
    expect(style.boxShadow).toBe('none');
    expect(style.backgroundColor).toBe('rgba(0, 0, 0, 0)');
    expect(style.borderRadius).toBe('0px');
    expect(style.borderTopWidth).toBe('0px');
  }
  expect(getComputedStyle(name).borderTopWidth).toBe('1px');
});

it('the phone occupation sheet preserves the custom identity draft and explicit save', async () => {
  await page.viewport(390, 844);
  harness.container.style.width = '390px';
  await renderWithAppProviders(harness, <Frame mobile><AccountSection mobile user={user} updateUser={vi.fn()} logout={vi.fn()} /></Frame>, { auth: user });
  await page.getByTestId('account-open-profile').click();
  const sheet = page.getByTestId('settings-account-occupation-sheet');
  await page.getByTestId('settings-account-occupation').click();
  await expect.element(sheet).toBeVisible();
  const popup = document.querySelector('[data-testid="settings-account-occupation-sheet"]')!;
  expect(popup.querySelector('.gg-phone-bottom-sheet-header .gg-phone-sheet-drag-handle')).not.toBeNull();
  expect(popup.querySelector('[data-option-value=""]')?.getAttribute('aria-checked')).toBe('true');
  await page.elementLocator(popup.querySelector('[data-option-value="other"]')!).click();
  const custom = page.getByTestId('settings-account-occupation-other');
  await custom.fill('手机页面验收');
  expect(writeOccupation).not.toHaveBeenCalled();
  await page.getByRole('button', { name: '保存', exact: true }).click();
  expect(writeOccupation).toHaveBeenCalledExactlyOnceWith(user.id, { key: 'other', text: '手机页面验收' });
});



