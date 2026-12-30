import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { createReactHarness, renderWithAppProviders, device } from '../../../../../../../tests/support/testHarness';
import { until } from '../../../../../../../tests/support/awaitCondition';
import { ConversationCard } from '@/components/chat/ConversationCard';
import { DevicesSection } from '@/components/settings/DevicesSection';
import { DevicesContext } from '@/store/devicesContext';
import { i18n, setLocalePreference } from '@/i18n';
import { fakeAppSettings } from '../../../../../../../tests/support/appSettingsDouble';
import { BrowserSettingsCard } from '@renderer/features/settings/components/BrowserSettingsCard';
import '@/i18n/registerSettingsCatalog';
import '@/styles/tokens.css';
import '@renderer/index.css';

const browser = vi.hoisted(() => ({ api: {} as Record<string, unknown> }));
vi.mock('@renderer/features/settings/use-app-settings-key', () => ({ useAppSettingsKey: () => browser.api }));
vi.mock('@renderer/features/settings/components/BrowserKernelSettingsConnected', () => ({ BrowserKernelSettingsConnected: () => null }));

// Renaming edits the name's own text: the row around it stays as it is, and nothing on the page moves.
let harness: ReturnType<typeof createReactHarness>;
beforeEach(async () => {
  harness = createReactHarness();
  await page.viewport(760, 620);
  setLocalePreference('en-US'); await i18n.changeLanguage('en-US');
});
afterEach(() => harness.cleanup());

const type = (element: Element) => {
  const { fontSize, fontWeight, lineHeight } = getComputedStyle(element);
  const { left, top, height } = element.getBoundingClientRect();
  return { fontSize, fontWeight, lineHeight, left, top, height };
};

async function openRename() {
  const rename = vi.fn(async (_id: string, _name: string) => {});
  const devices = [device('d-1', [], { label: 'studio', platform: 'linux' }), device('d-2', [], { label: 'render-box', platform: 'linux' })];
  const store = { devices, loading: false, error: null, refresh: async () => {}, rename, remove: async () => {}, listBoundAgents: async () => [] };
  await renderWithAppProviders(harness, <DevicesContext.Provider value={store}><DevicesSection onUpgrade={() => {}} /></DevicesContext.Provider>,
    { auth: { id: 'rename-in-place', nickname: 'tester' }, contacts: {} });
  const row = () => harness.container.querySelector<HTMLElement>('[data-device-id="d-1"]')!;
  await until('the list renders', () => !!row());
  await userEvent.click(row().querySelector('[data-testid="settings-device-summary"]')!);
  const before = { row: row().offsetHeight, name: type(row().querySelector('strong')!) };
  await userEvent.click(row().querySelector('[data-testid="settings-device-menu-button"]')!);
  await userEvent.click(page.getByTestId('settings-device-rename-button'));
  await expect.element(page.getByTestId('device-rename-input')).toHaveFocus();
  return { rename, row, before, input: () => row().querySelector<HTMLInputElement>('input') };
}

it('a device is renamed in its row: same height, same type, its second line, status and details still there', async () => {
  const { rename, row, before, input } = await openRename();
  expect(row().offsetHeight).toBe(before.row);
  expect(type(input()!)).toEqual(before.name);
  expect(row().querySelector('[data-testid="settings-device-kind"]')).not.toBeNull();
  expect(row().querySelector('[role="status"]')?.textContent).toBe('Online');
  expect(row().querySelector('.gg-device-expanded')).not.toBeNull();
  // The whole name is selected, so typing replaces it; leaving the field saves.
  await userEvent.keyboard('build-box');
  await userEvent.click(page.getByTestId('settings-devices-search'));
  await until('the field closes', () => input() === null);
  expect(rename).toHaveBeenCalledExactlyOnceWith('d-1', 'build-box');
});

it('Escape drops what was typed without saving it', async () => {
  const { rename, input } = await openRename();
  await userEvent.keyboard('nope{Escape}');
  await until('the field closes', () => input() === null);
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(rename).not.toHaveBeenCalled();
});

it.each([
  ['TypeError: Failed to fetch', 'Could not connect. Check your network and try again.'],
  ['permission denied for function rename_device', 'Could not rename it. Try again later.'],
])('a save that fails (%s) says so on the second line, in words for a person, and keeps the draft', async (cause, said) => {
  const { rename, row, before, input } = await openRename();
  rename.mockRejectedValueOnce(new Error(cause));
  await userEvent.keyboard('build-box{Enter}');
  await until('the failure is said', () => row().querySelector('[role="alert"]')?.textContent === said);
  expect(row().offsetHeight).toBe(before.row);
  expect(input()!.value).toBe('build-box');
  await userEvent.keyboard('{Escape}');
  await until('the failure goes with the field', () => input() === null && row().querySelector('[role="alert"]') === null);
});

/** Starts a rename of the other device while the first one's save is still out; `answer` settles that save. */
async function renameOtherWhileSaving() {
  const opened = await openRename();
  let answer!: { ok: () => void; fail: (error: Error) => void };
  opened.rename.mockImplementationOnce(() => new Promise<void>((ok, fail) => { answer = { ok, fail }; }));
  await userEvent.keyboard('build-box{Enter}');
  await until('the save is out', () => opened.rename.mock.calls.length === 1);
  const start = async (id: string) => {
    const row = harness.container.querySelector<HTMLElement>(`[data-device-id="${id}"]`)!;
    if (!row.querySelector('.gg-device-expanded')) await userEvent.click(row.querySelector('[data-testid="settings-device-summary"]')!);
    await userEvent.click(row.querySelector('[data-testid="settings-device-menu-button"]')!);
    await userEvent.click(page.getByTestId('settings-device-rename-button'));
    await until('its field is open', () => row.querySelector('input') === document.activeElement);
    return row;
  };
  return { ...opened, answer, start };
}

it('what is typed while a save runs is not taken and then lost: the name is read-only until the answer', async () => {
  const { rename, input } = await openRename();
  let fail!: (error: Error) => void;
  rename.mockImplementationOnce(() => new Promise<void>((_, reject) => { fail = reject; }));
  await userEvent.keyboard('build-box{Enter}');
  await until('the field waits', () => input()!.readOnly);
  await userEvent.keyboard('-2');
  expect(input()!.value).toBe('build-box');
  fail(new Error('Failed to fetch'));
  await until('the field takes text again', () => !input()!.readOnly);
  await userEvent.keyboard('-2');
  expect(input()!.value).toBe('build-box-2');
});

it('a save that answers late does not close the rename of another device', async () => {
  const { answer, start } = await renameOtherWhileSaving();
  const other = await start('d-2');
  answer.ok();
  await new Promise(resolve => setTimeout(resolve, 100));
  expect(other.querySelector('input')).toBe(document.activeElement);
});

it('a save that fails late does not leave its error for the next rename of that device', async () => {
  const { answer, start } = await renameOtherWhileSaving();
  await start('d-2');
  answer.fail(new Error('Failed to fetch'));
  await new Promise(resolve => setTimeout(resolve, 100));
  expect((await start('d-1')).querySelector('[role="alert"]')).toBeNull();
});

it('the conversation card keeps its size and its name type while the name is edited', async () => {
  await renderWithAppProviders(harness, <ConversationCard avatar={<span />} name="Release notes" subtitle="3 agents" onRename={async () => {}}
    notify={null} action={null} onDetails={() => {}} />, { auth: { id: 'rename-in-place', nickname: 'tester' }, contacts: {} });
  const card = harness.container.querySelector<HTMLElement>('[data-testid="conversation-card"]')!, height = card.offsetHeight;
  const before = type(card.querySelector('[data-testid="conversation-card-name"] span')!);
  await userEvent.click(page.getByTestId('conversation-card-name'));
  expect(card.offsetHeight).toBe(height);
  expect(type(card.querySelector('input')!)).toEqual(before);
});

it('a browser profile is renamed in its row, with its ••• still there', async () => {
  const profiles = [{ id: 'work', name: 'Work' }, { id: 'home', name: 'Home' }];
  const updateAsync = vi.fn(async () => undefined);
  browser.api = fakeAppSettings({ profiles, defaultProfileId: 'work' }, { updateAsync });
  await renderWithAppProviders(harness, <BrowserSettingsCard />, { auth: { id: 'rename-in-place', nickname: 'tester' }, contacts: {} });
  const more = page.getByRole('button', { name: 'Work browser profile actions' });
  const row = (more.element() as HTMLElement).closest<HTMLElement>('.gg-settings-row')!, height = row.offsetHeight;
  const before = type(row.querySelector('span')!);
  await userEvent.click(more);
  await userEvent.click(page.getByRole('menuitem', { name: 'Rename' }));
  await expect.element(page.getByRole('textbox', { name: 'Rename Work browser profile' })).toHaveFocus();
  expect(row.offsetHeight).toBe(height);
  expect(type(row.querySelector('input')!)).toMatchObject({ fontSize: before.fontSize, fontWeight: before.fontWeight, left: before.left, top: before.top });
  await expect.element(more).toBeVisible();
  await userEvent.keyboard('Office{Enter}');
  await until('the field closes', () => row.querySelector('input') === null);
  expect(updateAsync).toHaveBeenCalledExactlyOnceWith({ profiles: [{ id: 'work', name: 'Office' }, { id: 'home', name: 'Home' }] });
});

it('a browser profile whose save answers late does not close the rename of another one', async () => {
  let answer!: () => void;
  const updateAsync = vi.fn(() => new Promise<void>(resolve => { answer = resolve; }));
  browser.api = fakeAppSettings({ profiles: [{ id: 'work', name: 'Work' }, { id: 'home', name: 'Home' }], defaultProfileId: 'work' }, { updateAsync });
  await renderWithAppProviders(harness, <BrowserSettingsCard />, { auth: { id: 'rename-in-place', nickname: 'tester' }, contacts: {} });
  const start = async (name: string) => {
    await userEvent.click(page.getByRole('button', { name: `${name} browser profile actions` }));
    await userEvent.click(page.getByRole('menuitem', { name: 'Rename' }));
    await expect.element(page.getByRole('textbox', { name: `Rename ${name} browser profile` })).toHaveFocus();
    await until('the menu is gone', () => document.querySelector('[role="menuitem"]') === null);
  };
  await start('Work');
  await userEvent.keyboard('Office{Enter}');
  await until('the save is out', () => updateAsync.mock.calls.length === 1);
  await start('Home');
  answer();
  await new Promise(resolve => setTimeout(resolve, 100));
  await expect.element(page.getByRole('textbox', { name: 'Rename Home browser profile' })).toHaveFocus();
});
