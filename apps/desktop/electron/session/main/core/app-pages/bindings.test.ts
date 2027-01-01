import { beforeEach, expect, it, vi } from 'vitest';
import { bindings, forwardPageExit, type SurfaceBinding } from './bindings';

const h = vi.hoisted(() => ({ pageFocused: true, windowFocused: true, done: [] as string[] }));
vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => ({ isFocused: () => h.windowFocused }) },
  webContents: {
    fromId: (id: number) => ({
      isDestroyed: () => false,
      isFocused: () => id === 7 && h.pageFocused,
      focus: () => { h.done.push(`focus ${id}`); },
    }),
  },
}));
vi.mock('@main/lib/logger', () => ({ log: { warn: () => {} } }));
vi.mock('./bridge-host', () => ({ requireHost: () => ({ deliver: async () => { h.done.push('deliver'); } }) }));

beforeEach(() => {
  h.done = [];
  h.pageFocused = true;
  h.windowFocused = true;
  bindings.set(7, { extensionId: 'demo', workspace: null, conversation: null, resourceChat: null, tabId: 'tab', embedderId: 1, pageId: 7 } as unknown as SurfaceBinding);
});

it('gives the window the keyboard before a key leaves the App page', async () => {
  await forwardPageExit(7, 'session.focusComposer');
  expect(h.done).toEqual(['focus 1', 'deliver']);
});

it('moves no native focus for a page that does not hold it', async () => {
  h.pageFocused = false;
  await forwardPageExit(7, 'app.focusNextPane');
  expect(h.done).toEqual(['deliver']);
});

it('moves no native focus while its window is behind another', async () => {
  h.windowFocused = false;
  await forwardPageExit(7, 'session.focusComposer');
  expect(h.done).toEqual(['deliver']);
});
