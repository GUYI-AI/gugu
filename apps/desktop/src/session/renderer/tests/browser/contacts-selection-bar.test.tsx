import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { contactWithProfile, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import { SessionModalHost } from '@/components/SessionModalHost';
import { NoticeHost } from '@/components/NoticeHost';
import { notify } from '@/lib/notices';
import { toast as sonner } from 'sonner';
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
// The retired assistant, if any (its archive keeps the identity: mode keep).
const assistantRows = vi.hoisted(() => [] as { agent_user_id: string; device_id: string }[]);
vi.mock('@/lib/assistantBindingQuery', () => ({ assistantBindingQuery: async () => ({ data: [...assistantRows], error: null }) }));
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
  const from = (table: string) => table === 'directory'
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
  assistantRows.length = 0;
});
afterEach(() => {
  // The notice store outlives a render: clear it so one case's result does not show in the next one's pictures.
  sonner.dismiss();
  modalStore.closeModal();
  harness?.cleanup();
  document.documentElement.removeAttribute('data-theme');
  setLocalePreference(previousLocale);
});

const agent = (id: string, name: string) => contactWithProfile({ id, type: 'agent', display_name: name, owner_user_id: 'owner-1', device_id: null });
const agents = [agent('a-1', 'Release notes writer'), agent('a-2', 'Tunnel patrol'), agent('a-3', 'BU/CU regression'), agent('a-4', 'Code quality daily'),
  agent('a-5', 'Weekly metrics digest'), agent('a-6', 'Staging smoke runner'), agent('a-7', 'Design review notes')];
// A person: selectable alongside my agents, never archived.
const person = contactWithProfile({ id: 'p-1', type: 'human', display_name: 'Lin Qiao' });

async function render(removeOwnedAgent: (id: string) => Promise<void>, theme: 'light' | 'dark', locale: 'en-US' | 'zh-CN') {
  setLocalePreference(locale);
  document.documentElement.setAttribute('data-theme', theme);
  harness = createReactHarness();
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex;background:var(--bg);color:var(--fg)';
  await renderWithAppProviders(harness, <>
    <div data-desktop-shell="" style={{ display: 'flex', flex: 1, minHeight: 0 }}>
      <div data-contacts-modal="" style={{ display: 'flex', flex: 1, minHeight: 0 }}><ContactsPanel /></div>
    </div>
    <SessionModalHost />
    <NoticeHost />
  </>, {
    shellTab: 'contacts',
    // As ToastProvider: a toast is a notice on the one NoticeHost.
    toast: (title, tier, description) => notify({ title, description, tier }),
    auth: { id: 'owner-1', email: 'owner@example.com', nickname: 'Owner' },
    contacts: { contacts: [...agents, person], groupChats: [], removeOwnedAgent },
    chat: { chats: [] },
  });
}

const q = (selector: string) => harness.container.querySelector<HTMLElement>(selector);
async function select(ids: string[]) {
  const enter = [...harness.container.querySelectorAll<HTMLElement>('button')].find((button) => button.title === 'Select' || button.title === '多选')!;
  await page.elementLocator(enter).click();
  for (const id of ids) {
    if (id.startsWith('p-')) await page.elementLocator(q('[data-section-key="people"]')!).click();
    await until(`row ${id} is drawn`, () => !!q(`[data-testid="contacts-section-pane"] [data-contact-id="${id}"]`));
    // A DOM click: a locator click on the people row timed out (its role name doubles the name) while a DOM click selects it.
    const row = q(`[data-testid="contacts-section-pane"] [data-contact-id="${id}"]`)!;
    row.click();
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
  await until('the confirmation has faded in', () => document.getAnimations().every((animation) => animation.playState !== 'running'));
  await page.screenshot({ path: `__screenshots__/contacts-selection-bar/confirm-${theme}-${locale}.png` });
});

it('archives each of my selected agents as it would be archived alone, names the one that failed, and leaves the rest selected', async () => {
  taskDevice.set('a-1', 'dev-1');
  taskDevice.set('a-2', 'dev-1');
  taskDevice.set('a-4', 'dev-1');
  assistantRows.push({ agent_user_id: 'a-4', device_id: 'dev-1' });
  const removeOwnedAgent = vi.fn(async (id: string, _options?: { removeSocialIdentity?: boolean }) => {
    if (id === 'a-2') throw new Error('The device is offline. Try again when it is back online.');
  });
  await render(removeOwnedAgent, 'light', 'en-US');
  await select(['a-1', 'a-2', 'a-3', 'a-4', 'p-1']);
  expect(q('[data-contacts-selection-bar]')!.textContent).toContain('5 selected');
  await page.elementLocator(q('[data-testid="contacts-archive-selection"]')!).click();
  const dialog = page.getByRole('dialog', { name: 'Archive 4 agents' });
  await expect.element(dialog).toBeVisible();
  const text = dialog.element().textContent!;
  for (const name of ['Release notes writer', 'Tunnel patrol', 'BU/CU regression', 'Code quality daily']) expect(text).toContain(name);
  expect(text).not.toContain('Lin Qiao');
  // a-3 has no task on any device: it can only be removed; a-4 is the retired assistant: it keeps its identity.
  expect(text).toContain('These agents have no linked device and cannot be restored after removal from groups and contacts: BU/CU regression');
  expect(text).toContain('Retired assistant, keeps its identity, group memberships and contact relationships: Code quality daily');
  await until('the confirmation has faded in', () => document.getAnimations().every((animation) => animation.playState !== 'running'));
  await page.screenshot({ path: '__screenshots__/contacts-selection-bar/confirm-mixed-light-en-US.png' });
  await dialog.getByRole('button', { name: 'Archive 4 agents' }).click();
  await until('each agent was archived once', () => removeOwnedAgent.mock.calls.length === 4);
  // Only my agents, each with its own option: the person is never archived.
  expect(removeOwnedAgent.mock.calls.map(([id, options]) => [id, options])).toEqual([
    ['a-1', { removeSocialIdentity: true, requireSession: true }], ['a-2', { removeSocialIdentity: true, requireSession: true }],
    ['a-3', { removeSocialIdentity: true }], ['a-4', { removeSocialIdentity: false }],
  ]);
  await until('the failure is reported by name', () => document.body.textContent!.includes('· Tunnel patrol: The device is offline. Try again when it is back online.'));
  // a-3 could only be removed, so it is counted as a removal and the other two as archived.
  expect(document.body.textContent).toContain('Archived 2 agents');
  expect(document.body.textContent).toContain('Removed 1 agent');
  // The failed agent and the person stay selected; the archived ones leave the selection.
  await until('two are still selected', () => q('[data-contacts-selection-bar]')?.textContent?.includes('2 selected') ?? false);
  expect(q('[data-testid="contacts-section-pane"] [data-contact-id="p-1"]')!.getAttribute('aria-pressed')).toBe('true');
  // The result is told right above the bar that ran it (the bar is a notice anchor, as a composer is).
  const notice = document.querySelector<HTMLElement>('[data-sonner-toast]')!;
  await until('the notice has settled', () => notice.dataset.mounted === 'true'
    && notice.getAnimations({ subtree: true }).every((animation) => animation.playState !== 'running'));
  expect(Math.round(q('[data-contacts-selection-bar]')!.getBoundingClientRect().top - notice.getBoundingClientRect().bottom)).toBe(8);
  await page.screenshot({ path: '__screenshots__/contacts-selection-bar/partial-failure-light-en-US.png' });
});

it.each([
  ['light', 'en-US', 'and 2 more'], ['dark', 'en-US', 'and 2 more'], ['light', 'zh-CN', '等 2 个'], ['dark', 'zh-CN', '等 2 个'],
] as const)('a long selection lists five names and counts the rest, in the box and in the failure notice (%s, %s)', async (theme, locale, more) => {
  const ids = ['a-1', 'a-2', 'a-3', 'a-4', 'a-5', 'a-6', 'a-7'];
  for (const id of ids) taskDevice.set(id, 'dev-1');
  await render(async () => { throw new Error('The device is offline. Try again when it is back online.'); }, theme, locale);
  await select(ids);
  await page.elementLocator(q('[data-testid="contacts-archive-selection"]')!).click();
  await until('the archive confirmation opens', () => !!document.querySelector('[role="dialog"]'));
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  const names = agents.map((contact) => contact.display_name!);
  for (const name of names.slice(0, 5)) expect(dialog.textContent).toContain(name);
  for (const name of names.slice(5)) expect(dialog.textContent).not.toContain(name);
  expect(dialog.textContent).toContain(more);
  // All seven run on a device and none is the retired assistant: neither case line is shown.
  for (const line of ['have no linked device', 'Retired assistant', '没有关联设备', '已退役的助理']) expect(dialog.textContent).not.toContain(line);
  await until('the confirmation has faded in', () => document.getAnimations().every((animation) => animation.playState !== 'running'));
  await page.screenshot({ path: `__screenshots__/contacts-selection-bar/confirm-seven-${theme}-${locale}.png` });
  if (locale !== 'en-US' || theme !== 'light') return;
  await page.getByRole('dialog').getByRole('button', { name: 'Archive 7 agents' }).click();
  await until('the failures are reported', () => document.body.textContent!.includes('Archived 0 of 7 agents. Not archived:'));
  const notice = document.querySelector<HTMLElement>('[data-sonner-toast]')!;
  expect(notice.textContent).toContain('· Code quality daily: The device is offline. Try again when it is back online.');
  expect(notice.textContent).not.toContain('Staging smoke runner');
  expect(notice.textContent).toContain('and 2 more');
  // One failure per line.
  expect(notice.querySelector<HTMLElement>('[data-description]')!.innerText.split('\n')).toHaveLength(6);
  await until('the notice has settled', () => notice.dataset.mounted === 'true'
    && notice.getAnimations({ subtree: true }).every((animation) => animation.playState !== 'running'));
  expect(Math.round(q('[data-contacts-selection-bar]')!.getBoundingClientRect().top - notice.getBoundingClientRect().bottom)).toBe(8);
  await page.screenshot({ path: '__screenshots__/contacts-selection-bar/failure-seven-light-en-US.png' });
});
