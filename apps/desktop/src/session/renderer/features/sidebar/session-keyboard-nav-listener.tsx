import { registerKeyLayer } from '@renderer/lib/commands/key-layers';
import { useCommandProvider } from '@renderer/lib/commands/use-command-provider';
import { useEffect } from 'react';
import { useShortcutOverrides } from '@renderer/lib/hooks/useKeyboardShortcuts';
import { isDom } from '@shared/dom-realm';
import { aModalIsOpen } from '@renderer/lib/modal/modal-open';
import { focusComposer, keyboardSidebarRow, leaveComposer, regionKey } from '@renderer/app/keyboard-regions';
import { sessionKeyboardNav } from './session-keyboard-nav';
import { deepActiveElement } from './session-navigation-focus';

type SessionNavContext = 'nav' | 'composer-empty' | 'composer-text';

/** An agent's message box, and a chat's. */
const PROMPT_EDITOR_SELECTOR = '[data-testid="prompt-editor"], [data-testid="chat-composer"]';
/** Surfaces that own their keyboard outright and must never have a key taken from them. */
const KEY_OWNING_SURFACES = '.xterm, .cm-editor, webview, iframe, [data-app-page]';

function pathElements(event: Event): HTMLElement[] {
  // The session page runs inside an open shadow root in the gugu shell, where `event.target` is
  // retargeted to the host — only composedPath() sees the real element.
  return event.composedPath().filter((node): node is HTMLElement => isDom(node, 'HTMLElement'));
}

function focusedElementMatches(doc: Document, selector: string): boolean {
  const active = deepActiveElement(doc);
  return Boolean(active && active !== doc.body && active.closest(selector));
}

function closestInPath(event: KeyboardEvent, selector: string): HTMLElement | null {
  for (const element of pathElements(event)) {
    if (element.matches(selector)) return element;
    const found = element.closest(selector);
    if (isDom(found, 'HTMLElement')) return found;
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
 * property. The dispatcher leaves composing keys to the input method.
 */
function sessionNavContextFor(event: KeyboardEvent, doc = document): SessionNavContext | null {
  if (aModalIsOpen(doc)) return null;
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
  if (focusedElementMatches(doc, KEY_OWNING_SURFACES)) return null;

  const editor = closestInPath(event, PROMPT_EDITOR_SELECTOR);
  if (editor) return editor.textContent?.trim() ? 'composer-text' : 'composer-empty';

  // Any other text field (sidebar search, dialog inputs) keeps its own keys.
  if (closestInPath(event, 'input, textarea, select, [contenteditable="true"], [role="textbox"]')) {
    return null;
  }
  return 'nav';
}

/** Keys that only ever accompany another one, so pressing them is not "pressing another key". */
const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'CapsLock', 'AltGraph']);

/** A key that would produce text: exactly the case where the composer, not the list, should get it. */
function isPrintable(event: KeyboardEvent): boolean {
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  // Space activates the focused control on keyup. Moving focus now would type it into the composer.
  if (event.key === ' ' && closestInPath(event, 'button, summary, [role="button"], [role="checkbox"], [role="radio"], [role="switch"]')) return false;
  return [...event.key].length === 1;
}

function registerSessionNavigationKeys(): () => void {
  const onFocusIn = (event: FocusEvent) => {
    const element = pathElements(event)[0];
    if (element) sessionKeyboardNav.syncFocusFromElement(element);
  };
  document.addEventListener('focusin', onFocusIn);
  const stop = registerKeyLayer((event, owner) => {
    if (owner !== 'session.archiveHighlighted' && !MODIFIER_KEYS.has(event.key)) sessionKeyboardNav.clearPendingArchive();
    // A row can collect multiple digits. Elsewhere typing puts the character in the composer.
    if (owner || regionKey(event) || event.defaultPrevented) return;
    if (isPrintable(event) && sessionNavContextFor(event, document) === 'nav') focusComposer(document);
  });
  return () => {
    document.removeEventListener('focusin', onFocusIn);
    stop();
  };
}

export function SessionKeyboardNavListener() {
  const vim = useShortcutOverrides()?.vimNavigation === true;
  useCommandProvider({
    scopeId: 'app',
    getCommands: (doc = document, event) => {
      const context = event ? sessionNavContextFor(event, doc) : null;
      if (event && !context) return [];
      const exit = { id: 'session.leaveComposer' as const, enabled: vim && !!context && context !== 'nav',
        execute: () => { leaveComposer(doc); } };
      if (doc !== document) return [exit];
      const topic = event && keyboardSidebarRow()?.closest('[data-topic-row]')?.closest('[role="listitem"]');
      const agent = sessionKeyboardNav.target?.kind === 'conversation';
      const allowRowActions = event ? !!topic || agent : sessionKeyboardNav.isCursorOnSession;
      return [
        exit,
        {
          id: 'session.rename', enabled: !event || agent || !!topic, hideFromPalette: sessionKeyboardNav.cursor?.kind !== 'conversation',
          execute: session => { if (!topic) sessionKeyboardNav.startRename(session ? { kind: 'conversation', ...session } : undefined); },
        },
        {
          id: 'session.pinHighlighted', enabled: allowRowActions,
          execute: () => {
            if (topic) topic.querySelector<HTMLElement>('[data-row-action="pin"]')?.click();
            else sessionKeyboardNav.togglePin();
          },
        },
        {
          id: 'session.archiveHighlighted', enabled: allowRowActions && context !== 'composer-text',
          execute: () => {
            if (topic) topic.querySelector<HTMLElement>('[data-row-action="archive"]')?.click();
            else if (event) sessionKeyboardNav.pressArchive();
            else sessionKeyboardNav.archive();
          },
        },
      ];
    },
  }, 'global');
  useEffect(registerSessionNavigationKeys, []);
  return null;
}
