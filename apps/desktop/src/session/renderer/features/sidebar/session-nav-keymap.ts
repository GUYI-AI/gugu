import type { Hotkey } from '@tanstack/react-hotkeys';
import { matchesKeyboardEvent } from '@tanstack/react-hotkeys';
import type { CommandId } from '@shared/commands';

/**
 * behavior session-page「键盘导航」 — the key → action decision, kept as a pure function so the whole
 * rule set is testable without a DOM. The listener that uses it stays dumb.
 */

export const SESSION_NAV_SHORTCUT_KEYS = [
  'session.leaveComposer',
  'session.rename',
  'session.pinHighlighted',
  'session.archiveHighlighted',
] as const satisfies readonly CommandId[];

export type SessionNavShortcutKey = (typeof SESSION_NAV_SHORTCUT_KEYS)[number];

export type SessionNavHotkeys = Partial<Record<SessionNavShortcutKey, Hotkey | null>>;

/**
 * Where the keyboard currently is.
 *
 * behavior session-page「键盘导航」: inside a composer a key belongs to the composer unless it has
 * nothing to do there. ↑↓ always have something to do — they walk this session's own sent prompts —
 * so they never switch sessions, however empty the box looks. Emptiness is therefore NOT the gate;
 * it only decides whether ⌃X is an archive or the platform's cut.
 */
export type SessionNavContext =
  | 'nav'
  | 'composer-empty'
  /** Includes IME pre-edit: the value looks empty while the user is picking candidates. */
  | 'composer-text';

/** Actions allowed per context. */
const ALLOWED: Record<SessionNavContext, readonly SessionNavShortcutKey[]> = {
  nav: [
    'session.rename',
    'session.pinHighlighted',
    'session.archiveHighlighted',
  ],
  // Bare arrows remain prompt-history keys; ⌘↑/⌘↓ are the one list's (#2548: the chat list walks its rows).
  'composer-empty': [
    'session.leaveComposer',
    'session.rename',
    'session.pinHighlighted',
    'session.archiveHighlighted',
  ],
  // With text in the box ⌃X is the platform's cut. Rename and pin act on "the session you are in",
  // which is unambiguous while typing — so they stay available.
  'composer-text': [
    'session.leaveComposer',
    'session.rename',
    'session.pinHighlighted',
  ],
};

/**
 * Whether `event.defaultPrevented` should be read as "someone else owns this key".
 *
 * It normally is: the mention/slash popup claims ↑↓ by returning true from the suggestion plugin,
 * and ProseMirror calls preventDefault for it. But prosemirror-view's own captureKeyDown prevents
 * Escape (and Enter) on *every* keystroke, handled or not — measured on the real editor, alongside
 * the arrows, which it leaves alone. So inside a composer that flag says nothing about Escape, and
 * honouring it leaves Escape dead in every composer: the one key that has to work there. Nothing is
 * lost by claiming it — the popup explicitly declines Escape (combobox-popup returns false).
 */
export function deferToDefaultPrevented(key: string, context: SessionNavContext): boolean {
  // Outside a composer ProseMirror is not the one preventing, so the flag keeps its meaning.
  if (context === 'nav') return true;
  return key !== 'Escape';
}

export type SessionNavKeyEvent = Pick<
  KeyboardEvent,
  'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'isComposing'
>;

interface SessionNavLookupOptions {
  platform?: 'mac' | 'windows' | 'linux';
}

export function sessionNavShortcutFor(
  event: SessionNavKeyEvent,
  context: SessionNavContext,
  hotkeys: SessionNavHotkeys,
  options: SessionNavLookupOptions = {}
): SessionNavShortcutKey | null {
  const { platform } = options;
  // Candidate selection in an IME is exactly ↑↓ over a box the app cannot see, and while composing
  // the composer's value is still empty — trusting emptiness alone would steal those keys.
  if (event.isComposing) return null;

  for (const key of ALLOWED[context]) {
    const hotkey = hotkeys[key];
    // null = the user cleared this binding in settings, which means "off", not "fall back".
    if (!hotkey) continue;
    if (!matchesKeyboardEvent(event as KeyboardEvent, hotkey, platform)) continue;
    return key;
  }
  return null;
}
