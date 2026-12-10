// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import '@renderer/lib/stores/app-state';
import { showOnScreen, stayInEntry } from './screen-layout-actions';
import { screenLayout } from './screen-layout';
import { auxWindows } from './aux-windows';

// jsdom has no CSS.escape (block lookups escape their ids).
globalThis.CSS ??= { escape: (value: string) => value } as typeof CSS;

const chat = (chatId: string) => ({ kind: 'chat' as const, chatId });
// Created in another group and pulled into this one: it does not live here (#2599), so nothing else keeps it here.
const joined = { kind: 'session' as const, projectId: 'p', sessionId: 'joined' };
const sessionsOn = () => screenLayout.sessions.map((entry) => entry.sessionId);
const reset = () => {
  for (const id of [...auxWindows.windows.keys()]) auxWindows.remove(id);
  screenLayout.replaceWith(null);
  screenLayout.previous = null;
};

describe('a group\'s 「From other groups」 row opens its agent inside the group (owner 12-05)', () => {
  beforeEach(reset);
  afterEach(reset);

  it('opened from that row, the session stays on the group\'s screen; leaving and coming back to the group returns to it', () => {
    showOnScreen(chat('here'));
    stayInEntry(() => showOnScreen(joined));
    expect(sessionsOn()).toEqual(['joined']);
    expect(screenLayout.currentEntry).toBe('chat:here');
    showOnScreen(chat('elsewhere'));
    showOnScreen(chat('here'));
    expect(sessionsOn()).toEqual(['joined']);
    expect(screenLayout.currentEntry).toBe('chat:here');
  });

  it('opened any other way, the same session leaves the group\'s screen (it goes back to the group that created it)', () => {
    showOnScreen(chat('here'));
    showOnScreen(joined);
    expect(sessionsOn()).toEqual(['joined']);
    expect(screenLayout.currentEntry).not.toBe('chat:here');
    reset();
    // The inner column's ordinary rows open inside the screen too, but only what lives in the group stays there.
    showOnScreen(chat('here'));
    screenLayout.withinEntry(() => showOnScreen(joined));
    expect(screenLayout.currentEntry).not.toBe('chat:here');
  });
});
