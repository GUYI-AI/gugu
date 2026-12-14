import { describe, expect, it } from 'vitest';
import { hotkeyMatchesQuery } from './shortcut-format';

describe('hotkeyMatchesQuery', () => {
  it('on Windows and Linux: Ctrl+N is New agent only, not Ctrl+Shift+N', () => {
    for (const platform of ['windows', 'linux'] as const) {
      expect(hotkeyMatchesQuery('Mod+N', 'ctrl+n', platform)).toBe(true);
      expect(hotkeyMatchesQuery('Mod+Shift+N', 'ctrl+n', platform)).toBe(false);
      expect(hotkeyMatchesQuery('Mod+Shift+N', 'Ctrl+Shift+N', platform)).toBe(true);
      expect(hotkeyMatchesQuery('Mod+Shift+N', 'shift+mod+n', platform)).toBe(true);
      expect(hotkeyMatchesQuery('Mod+Tab', 'ctrl+t', platform)).toBe(false);
      expect(hotkeyMatchesQuery('Mod+Tab', 'ctrl+tab', platform)).toBe(true);
    }
  });

  it('on macOS: the keycap symbols in any order, and the key typed means exactly these modifiers', () => {
    expect(hotkeyMatchesQuery('Mod+Shift+N', '⇧⌘N', 'mac')).toBe(true);
    expect(hotkeyMatchesQuery('Mod+Shift+N', '⌘⇧n', 'mac')).toBe(true);
    expect(hotkeyMatchesQuery('Mod+Shift+N', '⌘N', 'mac')).toBe(false);
    expect(hotkeyMatchesQuery('Mod+N', '⌘N', 'mac')).toBe(true);
    expect(hotkeyMatchesQuery('Mod+N', 'cmd+n', 'mac')).toBe(true);
    expect(hotkeyMatchesQuery('Mod+L', 'ctrl+l', 'mac')).toBe(false);
  });

  it('matches spoken arrow labels without dropping or adding modifiers', () => {
    expect(hotkeyMatchesQuery('Alt+ArrowLeft', 'Alt Left Arrow', 'windows')).toBe(true);
    expect(hotkeyMatchesQuery('Mod+Shift+ArrowUp', 'Command Shift Up Arrow', 'mac')).toBe(true);
    expect(hotkeyMatchesQuery('Mod+ArrowDown', 'Control Down Arrow', 'linux')).toBe(true);
    expect(hotkeyMatchesQuery('Mod+Shift+ArrowDown', 'Control Down Arrow', 'linux')).toBe(false);
    expect(hotkeyMatchesQuery('Mod+ArrowDown', 'Command Shift Down Arrow', 'mac')).toBe(false);
    expect(hotkeyMatchesQuery('Mod+ArrowDown', '⌘↓', 'mac')).toBe(true);
    expect(hotkeyMatchesQuery('Mod+ArrowDown', 'Ctrl+ArrowDown', 'windows')).toBe(true);
  });

  it('modifiers alone find every key that has them; a lone separator is no key', () => {
    expect(hotkeyMatchesQuery('Mod+Shift+N', '⇧⌘', 'mac')).toBe(true);
    expect(hotkeyMatchesQuery('Mod+N', '⇧⌘', 'mac')).toBe(false);
    expect(hotkeyMatchesQuery('Mod+Shift+N', 'ctrl', 'windows')).toBe(true);
    expect(hotkeyMatchesQuery('Mod+N', '+', 'mac')).toBe(false);
    expect(hotkeyMatchesQuery('Mod+N', '  ', 'windows')).toBe(false);
  });
});
