/**
 * ThemeContext — Solid context that provides the current ChatTheme to all
 * descendant components in the chat tree.
 *
 * ChatRoot (or any test harness) provides the theme; component renderers that
 * need geometry constants (heights, paddings) call `useTheme()` to read them
 * rather than importing from per-component metrics files.
 *
 * The value is a reactive accessor `() => ChatTheme` so that a parent can
 * swap the theme without remounting the whole subtree — the accessor is
 * re-evaluated by any reactive computation that reads it.
 */

import type { ThemeVarKey } from '@session-chat/core/config';
import { vars } from '@session-chat/styles/theme.css';
import type { ChatTheme } from '@session-chat/core/theme';
import { DEFAULT_THEME } from '@session-chat/core/theme';
import { createContext, useContext } from 'solid-js';

export const ThemeContext = createContext<() => ChatTheme>(() => DEFAULT_THEME);

/** Returns the current ChatTheme reactive accessor from the nearest ThemeContext. */
export const useTheme = (): (() => ChatTheme) => useContext(ThemeContext);

/** Apply the same measurement-coupled typography to the transcript and to its portaled content. */
export function chatThemeStyle(theme: ChatTheme): Record<string, string> {
  const style: Record<string, string> = {};
  const tv = theme.themeVars;
  for (const k of Object.keys(tv) as ThemeVarKey[]) {
    const ref = String(vars[k]);
    style[ref.startsWith('var(') ? ref.slice(4, -1) : ref] = tv[k];
  }
  return style;
}
