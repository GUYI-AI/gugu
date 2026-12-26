// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { auxWindows } from './aux-windows';

// @@@aux-window-closing: a window that is closed stops counting as open at once, but what is drawn in it stays until the
// window is off the screen (the host hides it first), so a person never sees it half taken apart.
it('a closed window leaves the open windows at once and is kept as closing until it is off the screen', () => {
  const id = auxWindows.add({ kind: 'chat', chatId: 'c1' });
  auxWindows.setHandle(id, { closed: false } as Window);
  auxWindows.remove(id);
  expect(auxWindows.windows.has(id)).toBe(false);
  expect(auxWindows.closing.has(id)).toBe(true);
  auxWindows.closed(id);
  expect(auxWindows.closing.has(id)).toBe(false);
});

it('none of an account’s windows are drawn again for the next one', () => {
  const open = auxWindows.add({ kind: 'image', title: 'p', onClosed: () => {} }), closing = auxWindows.add({ kind: 'chat', chatId: 'c5' });
  auxWindows.setHandle(closing, { closed: false } as Window);
  auxWindows.remove(closing);
  auxWindows.setFocused(open);
  auxWindows.forgetAccount();
  expect([auxWindows.windows.has(open), auxWindows.closing.size, auxWindows.focusedWindowId]).toEqual([false, 0, null]);
});

it('a window that never opened, or is already gone, is not kept', () => {
  const never = auxWindows.add({ kind: 'chat', chatId: 'c2' });
  auxWindows.remove(never);
  const gone = auxWindows.add({ kind: 'chat', chatId: 'c3' });
  auxWindows.setHandle(gone, { closed: true } as Window);
  auxWindows.remove(gone);
  expect(auxWindows.closing.has(never) || auxWindows.closing.has(gone)).toBe(false);
});
