// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { auxWindows } from './aux-windows';
import { openInWindow, putBackFromWindow } from './screen-layout-actions';
import { screenLayout } from './screen-layout';

// jsdom has no CSS.escape (the placement reads the block's element to size the half).
globalThis.CSS ??= { escape: (value: string) => value } as typeof CSS;

const s = (sessionId: string) => ({ projectId: 'p', sessionId });
const windowed = (sessionId: string) => ({ kind: 'session' as const, ...s(sessionId) });
const sessionsOn = () => screenLayout.sessions.map((entry) => entry.sessionId);
const clear = () => {
  for (const id of [...auxWindows.windows.keys()]) auxWindows.remove(id);
  screenLayout.replaceWith(null);
};

describe('放回咕咕:回到原处,❌ 被动挤成并排', () => {
  beforeEach(clear);
  afterEach(clear);

  it('它原来是唯一一块,期间看了别的会话:放回 = 它自己一屏(和点它那一行一样),不和正看着的那块并排', () => {
    screenLayout.show(s('a'));
    openInWindow(windowed('a'));
    screenLayout.show(s('b'));
    putBackFromWindow(auxWindows.windowOfSession('a')!.id);
    expect(sessionsOn()).toEqual(['a']);
    expect(auxWindows.windows.size).toBe(0);
  });

  it('它原来和别的会话并排(人自己拼的),那块还在:贴回原来那一边', () => {
    screenLayout.show(s('a'));
    screenLayout.showBeside(s('b'));
    openInWindow(windowed('a'));
    expect(sessionsOn()).toEqual(['b']);
    putBackFromWindow(auxWindows.windowOfSession('a')!.id);
    expect(sessionsOn()).toEqual(['a', 'b']);
  });

  it('原来挨着的那块已经收掉:放回 = 它自己一屏', () => {
    screenLayout.show(s('a'));
    screenLayout.showBeside(s('b'));
    openInWindow(windowed('a'));
    screenLayout.show(s('c'));
    putBackFromWindow(auxWindows.windowOfSession('a')!.id);
    expect(sessionsOn()).toEqual(['a']);
  });
});
