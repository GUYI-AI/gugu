import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { contactWithProfile, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import { SessionModalHost } from '@/components/SessionModalHost';
import { NoticeHost } from '@/components/NoticeHost';
import { notify } from '@/lib/notices';
import { modalStore } from '@renderer/lib/modal/modal-store';
import { getLocaleSnapshot, setLocalePreference } from '@/i18n';
import '@/i18n/registerMainCatalog';
import '@/i18n/registerMessagingCatalog';
import '@/i18n/registerContactsCatalog';
import '@/styles/tokens.css';
import '@/styles/desktop-shell.css';
import '@renderer/index.css';

vi.mock('@/lib/chat', () => import('../../../../../../../tests/support/contactsChatServiceTestDouble'));
vi.mock('@/hooks/useAgentDisplayStatus', () => import('../../../../../../../tests/support/agentDisplayStatusTestDouble'));
vi.mock('@/lib/assistantBindingQuery', () => ({ assistantBindingQuery: async () => ({ data: [], error: null }) }));
// Which agents still have a task on a registered device: what the archive confirmation asks for each (choice / only).
const taskDevice = vi.hoisted(() => new Map<string, string | null>());
vi.mock('@/lib/supabase', async (original) => {
  const actual = await original<typeof import('@/lib/supabase')>();
  const chain = (result: (filters: Map<string, unknown>) => unknown) => {
    const filters = new Map<string, unknown>();
    const self: Record<string, unknown> = {
      select: () => self,
      eq: (column: string, value: unknown) => { filters.set(column, value); return self; },
      single: async () => ({ data: result(filters), error: null }),
      maybeSingle: async () => ({ data: result(filters), error: null }),
    };
    return self;
  };
  const from = (table: string) => table === 'users'
    ? chain((filters) => ({ id: filters.get('id'), device_id: taskDevice.get(String(filters.get('id'))) ?? null }))
    : chain((filters) => ({ device_id: filters.get('device_id') }));
  return {
    ...actual,
    getCurrentAuthUserId: async () => 'owner-1',
    identityDb: new Proxy(actual.identityDb, { get: (db, key, receiver) => key === 'from' ? from : Reflect.get(db, key, receiver) }),
  };
});

const { ContactsPanel } = await import('@/components/ContactsPanel');
const previousLocale = getLocaleSnapshot().preference;
let harness: ReturnType<typeof createReactHarness>;
beforeEach(async () => {
  await page.viewport(1280, 800);
  taskDevice.clear();
});
afterEach(() => {
  modalStore.closeModal();
  harness?.cleanup();
  document.documentElement.removeAttribute('data-theme');
  setLocalePreference(previousLocale);
});

const agent = (id: string, name: string) => contactWithProfile({ id, type: 'agent', display_name: name, owner_user_id: 'owner-1', device_id: null });
const agents = [agent('a-1', 'Release notes writer'), agent('a-2', 'Tunnel patrol'), agent('a-3', 'BU/CU regression'), agent('a-4', 'Code quality daily')];

async function render(removeOwnedAgent: (id: string) => Promise<void>, theme: 'light' | 'dark', locale: 'en-US' | 'zh-CN') {
  setLocalePreference(locale);
  document.documentElement.setAttribute('data-theme', theme);
  harness = createReactHarness();
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex;background:var(--bg);color:var(--fg)';
  await renderWithAppProviders(harness, <>
    <div data-desktop-shell="" style={{ display: 'flex', flex: 1, minHeight: 0 }}>
      <div data-contacts-modal="" style={{ display: 'flex', flex: 1, minHeight: 0 }}><ContactsPanel mobile={false} /></div>
    </div>
    <SessionModalHost />
    <NoticeHost />
  </>, {
    shellTab: 'contacts',
    // As ToastProvider: a toast is a notice on the one NoticeHost.
    toast: (title, tier, description) => notify({ title, description, tier }),
    auth: { id: 'owner-1', email: 'owner@example.com', nickname: 'Owner' },
    contacts: { contacts: agents, groupChats: [], removeOwnedAgent },
    chat: { chats: [] },
  });
}

const q = (selector: string) => harness.container.querySelector<HTMLElement>(selector);
async function select(ids: string[]) {
  const enter = [...harness.container.querySelectorAll<HTMLElement>('button')].find((button) => button.title === 'Select' || button.title === '多选')!;
  await page.elementLocator(enter).click();
  for (const id of ids) {
    await until(`row ${id} is drawn`, () => !!q(`[data-testid="contacts-section-pane"] [data-contact-id="${id}"]`));
    await page.elementLocator(q(`[data-testid="contacts-section-pane"] [data-contact-id="${id}"]`)!).click();
  }
  await until('the selection bar is up', () => !!q('[data-contacts-selection-bar]'));
}

it.each([
  ['light', 'en-US'], ['dark', 'en-US'], ['light', 'zh-CN'], ['dark', 'zh-CN'],
] as const)('the selection bar sits at the bottom of the content area, not the list column (%s, %s)', async (theme, locale) => {
  taskDevice.set('a-1', 'dev-1');
  taskDevice.set('a-2', 'dev-1');
  await render(async () => {}, theme, locale);
  await select(['a-1', 'a-2']);
  const bar = q('[data-contacts-selection-bar]')!.getBoundingClientRect();
  const content = q('[data-testid="contacts-section-pane"]')!.getBoundingClientRect();
  const nav = q('[data-testid="contacts-section-nav"]')!.closest<HTMLElement>('.gg-pane, [data-pane-role="nav"]') ?? q('[data-testid="contacts-section-nav"]')!.parentElement!;
  expect(bar.left).toBeGreaterThanOrEqual(content.left);
  expect(bar.right).toBeLessThanOrEqual(content.right);
  expect(Math.abs((bar.left + bar.right) / 2 - (content.left + content.right) / 2)).toBeLessThan(1);
  expect(content.bottom - bar.bottom).toBeGreaterThan(0);
  expect(content.bottom - bar.bottom).toBeLessThanOrEqual(32);
  expect(nav.contains(q('[data-contacts-selection-bar]'))).toBe(false);
  await page.screenshot({ path: `__screenshots__/contacts-selection-bar/bar-${theme}-${locale}.png` });
  await page.elementLocator(q('[data-testid="contacts-archive-selection"]')!).click();
  await until('the archive confirmation opens', () => !!document.querySelector('[role="dialog"]'));
  await page.screenshot({ path: `__screenshots__/contacts-selection-bar/confirm-${theme}-${locale}.png` });
});

it('archives each selected agent through the one confirmation and names the one that failed, with its reason', async () => {
  taskDevice.set('a-1', 'dev-1');
  taskDevice.set('a-2', 'dev-1');
  const removeOwnedAgent = vi.fn(async (id: string, _options?: { removeSocialIdentity?: boolean }) => {
    if (id === 'a-2') throw new Error('The device is offline. Try again when it is back online.');
  });
  await render(removeOwnedAgent, 'light', 'en-US');
  await select(['a-1', 'a-2', 'a-3']);
  expect(q('[data-contacts-selection-bar]')!.textContent).toContain('3 selected');
  await page.elementLocator(q('[data-testid="contacts-archive-selection"]')!).click();
  const dialog = page.getByRole('dialog', { name: 'Archive 3 agents' });
  await expect.element(dialog).toBeVisible();
  const text = dialog.element().textContent!;
  for (const name of ['Release notes writer', 'Tunnel patrol', 'BU/CU regression']) expect(text).toContain(name);
  // a-3 has no task on any device: it can only be removed, and the box says so by name.
  expect(text).toContain('Not running on any device, so only removed from groups and contacts: BU/CU regression');
  await page.screenshot({ path: '__screenshots__/contacts-selection-bar/confirm-mixed-light-en-US.png' });
  await dialog.getByRole('button', { name: 'Archive 3 agents' }).click();
  await until('each agent was archived once', () => removeOwnedAgent.mock.calls.length === 3);
  expect(removeOwnedAgent.mock.calls.map(([id, options]) => [id, options])).toEqual([
    ['a-1', { removeSocialIdentity: true }], ['a-2', { removeSocialIdentity: true }], ['a-3', { removeSocialIdentity: true }],
  ]);
  await until('the failure is reported by name', () => document.body.textContent!.includes('Tunnel patrol: The device is offline. Try again when it is back online.'));
  expect(document.body.textContent).toContain('Archived 2 of 3 agents. Not archived:');
  // The one that failed stays selected, ready for another try; the archived ones leave the selection.
  await until('only the failed agent is still selected', () => q('[data-contacts-selection-bar]')?.textContent?.includes('1 selected') ?? false);
  // The result is told right above the bar that ran it (the bar is a notice anchor, as a composer is).
  const notice = document.querySelector<HTMLElement>('[data-sonner-toast]')!;
  await until('the notice has settled', () => notice.dataset.mounted === 'true'
    && notice.getAnimations({ subtree: true }).every((animation) => animation.playState !== 'running'));
  expect(Math.round(q('[data-contacts-selection-bar]')!.getBoundingClientRect().top - notice.getBoundingClientRect().bottom)).toBe(8);
  await page.screenshot({ path: '__screenshots__/contacts-selection-bar/partial-failure-light-en-US.png' });
});
