import { registerKeyLayer } from '@renderer/lib/commands/keyboard-dispatcher';
import { commandRegistry } from '@renderer/lib/commands/registry';
import { useCommandProvider } from '@renderer/lib/commands/use-command-provider';
import { detectPlatform } from '@tanstack/react-hotkeys';
import { useEffect, useMemo } from 'react';
import { getEffectiveHotkey, useShortcutOverrides } from '@renderer/lib/hooks/useKeyboardShortcuts';
import { modalStore } from '@renderer/lib/modal/modal-store';
import { hasOpenModalDialog } from '@renderer/lib/modal/modal-open';
import { focusComposer, keyboardSidebarRow, leaveComposer, regionKey } from '@renderer/app/keyboard-regions';
import { sessionKeyboardNav } from './session-keyboard-nav';
import { deepActiveElement } from './session-navigation-focus';
import {
  deferToDefaultPrevented,
  SESSION_NAV_SHORTCUT_KEYS,
  sessionNavShortcutFor,
  type SessionNavContext,
  type SessionNavHotkeys,
  type SessionNavShortcutKey,
} from './session-nav-keymap';

const PLATFORM = detectPlatform();

/** The ProseMirror element every composer on the session page renders (session, group page, new task). */
/** An agent's message box, and a chat's. */
const PROMPT_EDITOR_SELECTOR = '[data-testid="prompt-editor"], [data-testid="chat-composer"]';
/** Surfaces that own their keyboard outright and must never have a key taken from them. */
const KEY_OWNING_SURFACES = '.xterm, .cm-editor, webview, iframe';

function pathElements(event: KeyboardEvent): HTMLElement[] {
  // The session page runs inside an open shadow root in the gugu shell, where `event.target` is
  // retargeted to the host — only composedPath() sees the real element.
  return event.composedPath().filter((node): node is HTMLElement => node instanceof HTMLElement);
}

function focusedElementMatches(selector: string): boolean {
  const active = deepActiveElement();
  return Boolean(active && active !== document.body && active.closest(selector));
}

function closestInPath(event: KeyboardEvent, selector: string): HTMLElement | null {
  for (const element of pathElements(event)) {
    if (element.matches(selector)) return element;
    const found = element.closest(selector);
    if (found instanceof HTMLElement) return found;
  }
  return null;
}

function hasKeyboardOwningOverlay(event: KeyboardEvent): boolean {
  return Boolean(
    closestInPath(
      event,
      '[role="dialog"], [role="menu"], [role="listbox"], [data-slot="popover-content"], [data-slot="popover-popup"], [data-slot="sheet-content"]',
    ),
  );
}


/**
 * Which of the three rule sets applies to this event, or null for "not ours".
 *
 * The composer is TipTap, so "empty" is read off the rendered document rather than a value
 * property. IME pre-edit deliberately counts as text: mid-composition the document is still empty
 * but ↑↓ belong to the candidate list.
 */
export function sessionNavContextFor(event: KeyboardEvent): {
  context: SessionNavContext;
} | null {
  if (modalStore.isOpen || hasOpenModalDialog()) return null;
  if (hasKeyboardOwningOverlay(event)) return null;
  // Terminals, editors and the in-app browser keep every key: ⌃R stays reverse-history-search,
  // ↑ stays "previous command", ← stays the caret. The host cannot tell whether a TUI's prompt
  // line is empty — that grid is drawn by another process — and every approximation we measured
  // (counting keystrokes, comparing cursor columns, diffing the screen) breaks on deleting,
  // pasting, soft-wrapped input or content the TUI fills in itself. Owner 2026-08-10: 有 bug 宁愿
  // 不加。The terminal's ways out are F6 and ⇧Esc (keyboard-dispatcher, source 'terminal').
  if (closestInPath(event, KEY_OWNING_SURFACES)) return null;
  // An embedded page (extension tab, in-app browser) owns the keyboard while it holds focus, even
  // when a key reaches us: Electron re-dispatches keys the guest did not consume onto the
  // embedder's <body>, so the event path never contains the <webview>. Without this, typing into
  // an extension's text field jumped the caret into the session composer / terminal (#6387,
  // owner 2026-09-24「输不进去啊」). Judged by who holds focus, not by where the event landed.
  if (focusedElementMatches(KEY_OWNING_SURFACES)) return null;

  const editor = closestInPath(event, PROMPT_EDITOR_SELECTOR);
  if (editor) {
    if (event.isComposing) return { context: 'composer-text' };
    return { context: editor.textContent?.trim() ? 'composer-text' : 'composer-empty' };
  }

  // Any other text field (sidebar search, dialog inputs) keeps its own keys.
  if (closestInPath(event, 'input, textarea, select, [contenteditable="true"], [role="textbox"]')) {
    return null;
  }
  return { context: 'nav' };
}

/** Keys that only ever accompany another one, so pressing them is not "pressing another key". */
const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'CapsLock', 'AltGraph']);

/** A key that would produce text: exactly the case where the composer, not the list, should get it. */
function isPrintable(event: KeyboardEvent): boolean {
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  return [...event.key].length === 1;
}

function runShortcut(key: SessionNavShortcutKey): boolean {
  if (key === 'session.leaveComposer') return leaveComposer(document);
  // The keyboard stands on a topic: pin and close are that row's own buttons; a topic has no rename.
  const topic = keyboardSidebarRow()?.closest('[data-topic-row]')?.closest('[role="listitem"]');
  if (topic) {
    topic.querySelector<HTMLElement>(`[data-row-action="${key === 'session.pinHighlighted' ? 'pin' : key === 'session.archiveHighlighted' ? 'archive' : ''}"]`)?.click();
    return true;
  }
  switch (key) {
    case 'session.rename':
      return commandRegistry.dispatch('session.rename');
    case 'session.pinHighlighted':
      return sessionKeyboardNav.togglePin();
    case 'session.archiveHighlighted':
      return sessionKeyboardNav.pressArchive();
  }
}

function registerSessionNavigationKeys(hotkeys: SessionNavHotkeys): () => void {
  const onFocusIn = (event: FocusEvent) => {
    const element = event
      .composedPath()
      .find((node): node is Element => node instanceof Element);
    if (element) sessionKeyboardNav.syncFocusFromElement(element);
  };
  // Esc on an open @ or / list closes that list and no more. Read before the editor hears the key: by the time it
  // bubbles here the list is already gone.
  let closesList = false;
  const onCapture = (event: KeyboardEvent) => {
    closesList = event.key === 'Escape' && closestInPath(event, PROMPT_EDITOR_SELECTOR)?.getAttribute('aria-expanded') === 'true';
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (closesList) return;
    if (regionKey(event)) { sessionKeyboardNav.clearPendingArchive(); return; }
    const where = sessionNavContextFor(event);
    if (!where) return;
    const { context } = where;
    // TipTap prevents ArrowUp/ArrowDown in an empty editor for its own history handling. A chord
    // with ⌘ / ⌃ is never the editor's to claim here; overlays have already been filtered above,
    // so only unmodified keys defer.
    if (
      event.defaultPrevented &&
      !(event.metaKey || event.ctrlKey) &&
      deferToDefaultPrevented(event.key, context)
    ) {
      return;
    }
    const shortcut = sessionNavShortcutFor(event, context, hotkeys, { platform: PLATFORM });
    // behavior session-page「键盘导航」: an armed archive is cancelled by "按下任何其它键", not only by
    // the few that happen to move the cursor. Held modifiers are excluded — the second ⌃X starts
    // with a Control keydown, which would otherwise disarm the very press meant to confirm.
    if (shortcut !== 'session.archiveHighlighted' && !MODIFIER_KEYS.has(event.key)) {
      sessionKeyboardNav.clearPendingArchive();
    }
    if (!shortcut) {
      // behavior session-page「键盘导航」: typing while the nav layer holds the keyboard jumps back
      // into the composer without eating the character. Focusing during keydown is enough — the
      // resulting text input is delivered to whatever is focused by then — so this deliberately
      // does NOT preventDefault. On a row the keyboard went to, regionKey has taken the letter.
      if (context === 'nav' && isPrintable(event)) focusComposer(document);
      return;
    }
    if (!runShortcut(shortcut)) return;
    event.preventDefault();
    event.stopPropagation();
  };
  document.addEventListener('focusin', onFocusIn);
  document.addEventListener('keydown', onCapture, true);
  const stopLayer = registerKeyLayer(onKeyDown);
  return () => {
    document.removeEventListener('focusin', onFocusIn);
    document.removeEventListener('keydown', onCapture, true);
    stopLayer();
  };
}

/**
 * behavior session-page「键盘导航」. A key layer of the one dispatcher rather than per-composer wiring: by the
 * time the event reaches it, TipTap's suggestion plugin has already claimed ↑↓ if a mention or
 * slash popup is open (ProseMirror calls preventDefault when a plugin handles a key), so
 * `defaultPrevented` is a "someone else owns this key" signal and no popup sniffing or
 * cross-package prop threading is needed — with one measured exception, see
 * `deferToDefaultPrevented`.
 */
export function SessionKeyboardNavListener() {
  const keyboard = useShortcutOverrides();
  useCommandProvider({
    scopeId: 'app',
    getCommands: () => [{
      id: 'session.rename',
      hideFromPalette: sessionKeyboardNav.cursor?.kind !== 'conversation',
      execute: (session) => sessionKeyboardNav.startRename(session ? { kind: 'conversation', ...session } : undefined),
    }, ...(sessionKeyboardNav.isCursorOnSession ? [
      { id: 'session.pinHighlighted' as const, execute: () => sessionKeyboardNav.togglePin() },
      { id: 'session.archiveHighlighted' as const, execute: () => sessionKeyboardNav.archive() },
    ] : [])],
  }, 'window');

  const hotkeys = useMemo<SessionNavHotkeys>(() => {
    const map: SessionNavHotkeys = {};
    for (const key of SESSION_NAV_SHORTCUT_KEYS) map[key] = getEffectiveHotkey(key, keyboard);
    return map;
  }, [keyboard]);

  useEffect(() => registerSessionNavigationKeys(hotkeys), [hotkeys]);

  return null;
}
