import { formatHotkeyText, formatShortcutKey, getShortcutKeys } from '@renderer/lib/ui/shortcut-format';
import { detectPlatform, parseHotkey } from '@tanstack/react-hotkeys';
import { act } from 'react';
import { userEvent } from '@vitest/browser/context';
import KeyboardSettingsCard from '@renderer/features/settings/components/KeyboardSettingsCard';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ update: vi.fn(), toast: vi.fn(), keyboard: {} as Record<string, string | boolean | null> }));
vi.mock('@renderer/lib/hooks/use-toast', () => ({ toast: host.toast }));
vi.mock('@renderer/features/settings/use-terminal-enabled', async importOriginal => ({
  ...await importOriginal<typeof import('@renderer/features/settings/use-terminal-enabled')>(),
  useTerminalEnabled: () => ({ state: 'value', value: false }),
}));
vi.mock('@renderer/features/settings/use-app-settings-key', async () => {
  const { fakeAppSettings } = await import('../../../../../../../tests/support/appSettingsDouble');
  return { useAppSettingsKey: () => fakeAppSettings(host.keyboard, { update: host.update }) };
});

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  host.keyboard = {};
  host.update.mockClear();
  host.toast.mockClear();
});

async function renderKeyboard() {
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  cleanup = async () => { await act(async () => root.unmount()); container.remove() };
  await act(async () => root.render(<KeyboardSettingsCard />));
  return container;
}

it('shows both directions and their alternative keys before enabling Vim navigation', async () => {
  const row = (await renderKeyboard()).querySelector('.gg-settings-row-description')!;
  expect(row.textContent).toContain(formatHotkeyText('Mod+]') + ' / F6');
  expect(row.textContent).toContain(formatHotkeyText('Mod+[') + ' / ' + formatHotkeyText('Shift+F6'));
});

it('uses the configured keys and omits cleared aliases from the Vim description', async () => {
  host.keyboard = { 'app.focusNextPane': 'Alt+J', 'app.focusPreviousPane': null };
  const row = (await renderKeyboard()).querySelector('.gg-settings-row-description')!;
  expect(row.textContent).toContain(formatHotkeyText('Alt+J'));
  expect(row.textContent).not.toContain(formatHotkeyText('Shift+F6'));
  expect(row.textContent).not.toContain(formatHotkeyText('Mod+]'));
});

it('records a chord for an in-app shortcut', async () => {
  const container = await renderKeyboard();
  const record = container.querySelector<HTMLButtonElement>('[data-command-id="app.library"] button.justify-end')!;
  await userEvent.click(record);
  await userEvent.keyboard('{Control>}{Shift>}{F11}{/Shift}{/Control}');
  expect(host.update).toHaveBeenCalledWith({ 'app.library': expect.stringContaining('F11') });
  expect(host.toast).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ description: expect.stringContaining('F11') }));
});

const rowIds = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('[data-command-id]')].map((row) => row.dataset.commandId);

it('finds a shortcut by its name, or by its key as the keycaps write it', async () => {
  const container = await renderKeyboard();
  const search = container.querySelector<HTMLInputElement>('input[type=search]')!;
  await userEvent.fill(search, 'browser url');
  expect(rowIds(container)).toEqual(['session.browserFocusUrl', 'session.browserOpenExternal', 'session.browserCopyUrl']);
  await userEvent.fill(search, formatHotkeyText('Mod+L'));
  expect(rowIds(container)).toEqual(['session.browserFocusUrl']);
  // The parts of a key in any order: as the keycaps write them, reversed, and as text.
  // Reversed by key, not by character: Ctrl+Shift+N → N+Shift+Ctrl, ⇧⌘N → N+⌘+⇧.
  const keycaps = getShortcutKeys(parseHotkey('Mod+Shift+N', detectPlatform())).map((key) => formatShortcutKey(key));
  await userEvent.fill(search, keycaps.reverse().join('+'));
  expect(rowIds(container)).toEqual(['app.newGroupChat']);
  await userEvent.fill(search, 'shift+mod+n');
  expect(rowIds(container)).toEqual(['app.newGroupChat']);
  // The key itself typed: exactly these modifiers (⌘N is New agent, not also New group chat).
  await userEvent.fill(search, formatHotkeyText('Mod+N'));
  expect(rowIds(container)).toEqual(['app.newSession']);
  await userEvent.fill(search, 'mod+n');
  expect(rowIds(container)).toEqual(['app.newSession']);
  // Modifiers alone: every key that has them.
  await userEvent.fill(search, formatHotkeyText('Mod+Shift+N').replace(/n$/i, ''));
  expect(rowIds(container)).toContain('app.newGroupChat');
  expect(rowIds(container)).not.toContain('app.newSession');
  // A lone "+" is no key: it finds only text that has one ("Open the + menu of the focused pane").
  await userEvent.fill(search, '+');
  expect(rowIds(container)).toEqual(['session.openAddMenu']);
  await userEvent.fill(search, 'no such shortcut');
  expect(rowIds(container)).toEqual([]);
  expect(container.textContent).toContain('no such shortcut');
});

it('the Changed filter keeps only the shortcuts changed from their defaults', async () => {
  host.keyboard = { 'app.library': 'Mod+Alt+H' };
  const container = await renderKeyboard();
  const changed = [...container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find((button) => /1$/.test(button.textContent!))!;
  await userEvent.click(changed);
  expect(changed.getAttribute('aria-pressed')).toBe('true');
  expect(rowIds(container)).toEqual(['app.library']);
});

it('a shortcut recorded again as its own default is not counted as changed', async () => {
  host.keyboard = { 'session.browserFocusUrl': 'Mod+L' };
  const container = await renderKeyboard();
  const changed = [...container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find((button) => /^Changed/.test(button.textContent!))!;
  expect(changed.textContent).toBe('Changed');
  await userEvent.click(changed);
  expect(rowIds(container)).toEqual([]);
});

it('with Vim navigation on, its own default keys are no change; a key cleared is one', async () => {
  host.keyboard = { vimNavigation: true };
  const changedButton = (container: HTMLElement) => [...container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find((button) => /^Changed/.test(button.textContent!))!;
  expect(changedButton(await renderKeyboard()).textContent).toBe('Changed');
  await cleanup?.();
  host.keyboard = { vimNavigation: true, 'session.focusComposer': null };
  const container = await renderKeyboard();
  await userEvent.click(changedButton(container));
  expect(rowIds(container)).toEqual(['session.focusComposer']);
});
