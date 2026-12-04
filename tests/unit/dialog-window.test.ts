import type { BrowserWindow } from 'electron';
import { afterEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ focused: null as unknown }));
vi.mock('electron', () => ({ BrowserWindow: { getFocusedWindow: () => state.focused } }));

const { dialogWindowFor } = await import('../../apps/desktop/electron/foundation/main-window');
afterEach(() => { state.focused = null; });

const mainFrame = { id: 'main-frame' };
const main = { webContents: { mainFrame, opener: null } } as unknown as BrowserWindow;
const popOut = { webContents: { mainFrame: { id: 'pop-out' }, opener: mainFrame } } as unknown as BrowserWindow;
const other = { webContents: { mainFrame: { id: 'other' }, opener: null } } as unknown as BrowserWindow;

it('puts a dialog the main page asked for on the pop-out the person is in', () => {
  state.focused = popOut;
  expect(dialogWindowFor(main)).toBe(popOut);
});

it('keeps it on the asking window when that window has the focus, another window does, or none does', () => {
  state.focused = main;
  expect(dialogWindowFor(main)).toBe(main);
  state.focused = other;
  expect(dialogWindowFor(main)).toBe(main);
  state.focused = null;
  expect(dialogWindowFor(main)).toBe(main);
});

it('has no window when there is no asking window', () => {
  state.focused = popOut;
  expect(dialogWindowFor(null)).toBeNull();
});
