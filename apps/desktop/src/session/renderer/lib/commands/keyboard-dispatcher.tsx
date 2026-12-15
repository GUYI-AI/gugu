import { detectPlatform, matchesKeyboardEvent, parseHotkey, type Hotkey } from '@tanstack/react-hotkeys';
import { useEffect } from 'react';
import { observer } from 'mobx-react-lite';
import { desktopIpc } from '@/platform/desktopIpc';
import { readAuxLayers } from '@renderer/app/aux-layers';
import { revealSessionpage } from '@/hooks/useSessionpageReveal';
import { effectiveAliases } from '@shared/effective-hotkey';
import { isImeComposing } from '@/lib/ime';
import { COMMANDS, getEffectiveHotkey, isHostCommandId, type CommandId, useShortcutOverrides } from '@renderer/lib/hooks/useKeyboardShortcuts';
import { isEmbedVisible, subscribeEmbedVisibility } from '@renderer/lib/portal-container';
import { aModalIsOpen } from '@renderer/lib/modal/modal-open';
import { commandRegistry } from './registry';
import { isDom } from '@shared/dom-realm';

type Overrides = ReturnType<typeof useShortcutOverrides>;
/** Where the key came from. 'aux' = a popped-out window's document; 'terminal' = handed over by xterm's own key handler. */
type KeySource = 'capture' | 'bubble' | 'aux' | 'terminal';

const PLATFORM = detectPlatform();
const TEXT_FIELD = 'input, textarea, select, [contenteditable="true"], [contenteditable=""]';
const TERMINAL_COMMANDS: ReadonlySet<CommandId> = new Set(['session.tabNext', 'session.tabPrev', 'app.focusNextPane', 'app.focusPreviousPane', 'session.focusComposer']);
let overrides: Overrides = null;

/** The element the key really started on. The task page is in an open shadow root, so `event.target` is its host here. */
function origin(event: Event): HTMLElement | null {
  return event.composedPath().find((node): node is HTMLElement => isDom(node, 'HTMLElement')) ?? null;
}

function inTextField(element: HTMLElement | null): boolean {
  if (!element) return false;
  if (isDom(element, 'HTMLInputElement')) return !['button', 'submit', 'reset', 'checkbox', 'radio'].includes(element.type);
  return element.closest(TEXT_FIELD) !== null;
}

/** A bare key or a Shift/Alt chord belongs to a text field the user is typing in; ⌘/Ctrl chords and Escape do not. */
function yieldsToText(id: CommandId, hotkey: Hotkey): boolean {
  const own = COMMANDS[id].ignoreInputs;
  if (own !== undefined) return own;
  const parsed = parseHotkey(hotkey, PLATFORM);
  return !(parsed.ctrl || parsed.meta || parsed.key === 'Escape');
}

let revealedFor: CommandId | null = null;
/** Whether the command being dispatched was keyed while the task page was hidden, and brought it forward to run there. */
export function keyRevealedTaskPage(): boolean {
  return revealedFor !== null;
}

function runWhenVisible(id: CommandId, doc: Document): void {
  if (isEmbedVisible()) { commandRegistry.dispatch(id, undefined, doc); return; }
  // The task page has to be on screen before its modal can take focus.
  const stop = subscribeEmbedVisibility(() => {
    if (!isEmbedVisible()) return;
    stop();
    requestAnimationFrame(() => {
      revealedFor = id;
      // The visible page can have a new provider. Look up only the already chosen command ID.
      try { commandRegistry.dispatch(id, undefined, doc); } finally { revealedFor = null; }
    });
  });
  revealSessionpage();
}

export function dispatchKey(event: KeyboardEvent, source: KeySource): boolean {
  return handleKey(event, source) !== undefined;
}

function handleKey(event: KeyboardEvent, source: KeySource): CommandId | undefined {
  if (commandRegistry.shortcutsPaused || isImeComposing(event) || overrides === null) return;
  const bindingsOverride = overrides;
  const start = origin(event);
  const doc = start?.ownerDocument ?? event.view?.document ?? document;
  const inEditor = !!start?.closest('.cm-editor');
  const captureAll = !!start?.closest('[data-key-capture]');
  const typing = source !== 'terminal' && inTextField(start);
  const command = commandRegistry.resolve(doc, id => {
    if (!isHostCommandId(id)) return false;
    // ProseMirror prevents Escape even without a suggestion. An open suggestion already took it in bindDocumentKeys.
    if (source === 'aux' && event.defaultPrevented &&
      !(id === 'session.leaveComposer' && event.key === 'Escape')) return false;
    // A non-Mac terminal keeps shell control sequences except for tab navigation and the ways out.
    if (source === 'terminal' && PLATFORM !== 'mac' && !TERMINAL_COMMANDS.has(id)) return false;
    const def = COMMANDS[id];
    // Capture phase: the entry keys a terminal or modal root would swallow, and everything while a code editor holds
    // focus (CodeMirror stops the keys its keymaps bind) except what the editor keeps for itself.
    const capture = def.capture || captureAll || (inEditor && !def.ignoreWhenCodeEditorFocused);
    if (source === 'capture' && !capture || source === 'bubble' && capture) return false;
    const bindings = [getEffectiveHotkey(id, bindingsOverride), ...effectiveAliases(id, bindingsOverride)];
    const match = bindings.find(binding => {
      if (!binding) return false;
      // In a terminal ⌃[ is Escape and ⌃] a control byte, on every platform: F6 and ⇧Esc are the ways out.
      if (source === 'terminal' && event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && /^[[\]]$/.test(event.key)) return false;
      if (typeof binding === 'string') return matchesKeyboardEvent(event, binding as Hotkey, PLATFORM);
      return binding.region === 'navigation' && !!start?.closest('[data-region="left-sidebar"], [data-inner-sidebar-section]') &&
        event.key === binding.character && !event.metaKey && (!event.ctrlKey || event.getModifierState('AltGraph'));
    });
    if (!match) return false;
    if (def.workspaceShortcut && (source === 'aux' || source === 'terminal' || typing || inEditor || start?.isContentEditable ||
      aModalIsOpen() || event.composedPath().some(node => isDom(node, 'Element') &&
        node.matches('[role="textbox"], [role="combobox"], [role="dialog"], [role="alertdialog"], [role="menu"], [cmdk-root], [data-slot="popover-content"], [data-slot="popover-popup"]')))) return false;
    if (typing && !def.capture && !inEditor && (typeof match !== 'string' || yieldsToText(id, match as Hotkey))) return false;
    // @@@native-editor-find — CodeMirror owns replacement, regex and selection search; only app.find yields.
    if (id === 'app.find' && start?.closest('.cm-editor, [cmdk-root], [role=menu]')) return false;
    return true;
  }, event);
  if (!command || !isHostCommandId(command.id)) return;
  const id = command.id;
  event.preventDefault();
  if (source === 'capture') event.stopImmediatePropagation();
  else event.stopPropagation();
  if (!commandRegistry.sessionPageVisible && COMMANDS[id].whenSessionPageHidden === 'reveal') {
    runWhenVisible(id, doc);
  } else command.execute();
  return id;
}

/** Stateful row navigation can clear a pending gesture on a command, but never act on its key again. */
type KeyLayer = (event: KeyboardEvent, owner?: CommandId) => void;
const documentLayers = new WeakMap<Document, Set<KeyLayer>>();
export function registerKeyLayer(layer: KeyLayer, doc = document): () => void {
  const layers = documentLayers.get(doc) ?? new Set<KeyLayer>();
  documentLayers.set(doc, layers);
  layers.add(layer);
  return () => { layers.delete(layer); };
}

function install(): () => void {
  const sync = () => commandRegistry.setSessionPageVisible(isEmbedVisible());
  sync();
  const stopVisibility = subscribeEmbedVisibility(sync);
  const stopKeys = bindDocumentKeys(document);
  const stopSwipe = desktopIpc()?.eventOn('window:tab-history-swipe', data => {
    const { frameName, direction } = data as { frameName: string; direction: string };
    const doc = frameName ? readAuxLayers().find(layer => layer.doc.defaultView?.name === frameName)?.doc : document;
    if (doc && (direction === 'left' || direction === 'right')) {
      commandRegistry.dispatch(direction === 'left' ? 'app.navigateBack' : 'app.navigateForward', undefined, doc);
    }
  });
  return () => { stopVisibility(); stopKeys(); stopSwipe?.(); };
}

/** Keys pressed in each document, counted as they arrive (a modifier held alone is not one). */
const pressed = new WeakMap<Document, number>();
const MODIFIER_KEY = /^(Shift|Control|Alt|AltGraph|Meta|CapsLock)$/;
/** How many keys have been pressed in `doc`: a wait that started at one key reads whether another came after it. */
export function keysPressed(doc: Document): number {
  return pressed.get(doc) ?? 0;
}

/** Pop-outs own their document and its text fields. Only the main window owns the sidebar key layers. */
export function bindDocumentKeys(doc: Document, auxiliary?: (event: KeyboardEvent) => void): () => void {
  const stopContext = trackCommandContext(doc);
  // Esc on an open @ or / list closes that list and no more. Read before the text box hears the key: by the time it
  // bubbles the list is already gone.
  let closesList = false;
  let captureAll = false;
  const capture = (event: KeyboardEvent) => {
    const start = origin(event);
    captureAll = !!start?.closest('[data-key-capture]');
    closesList = event.key === 'Escape' && !!start?.closest('[contenteditable="true"][aria-expanded="true"]');
    if (!MODIFIER_KEY.test(event.key)) pressed.set(doc, keysPressed(doc) + 1);
    if (captureAll) dispatchKey(event, auxiliary ? 'aux' : 'capture');
    else if (!auxiliary && !closesList) dispatchKey(event, 'capture');
  };
  const bubble = (event: KeyboardEvent) => {
    if (closesList) return;
    const owner = captureAll ? undefined : handleKey(event, auxiliary ? 'aux' : 'bubble');
    if (auxiliary && !owner && overrides?.vimNavigation && !commandRegistry.shortcutsPaused && !isImeComposing(event)) auxiliary(event);
    for (const layer of documentLayers.get(doc) ?? []) layer(event, owner);
  };
  doc.addEventListener('keydown', capture, true);
  doc.addEventListener('keydown', bubble);
  return () => {
    stopContext();
    doc.removeEventListener('keydown', capture, true);
    doc.removeEventListener('keydown', bubble);
  };
}

function trackCommandContext(doc: Document): () => void {
  const context = (event: Event) => {
    const element = origin(event);
    if (element) commandRegistry.setContext(element);
  };
  doc.addEventListener('focusin', context, true);
  doc.addEventListener('pointerdown', context, true);
  return () => {
    doc.removeEventListener('focusin', context, true);
    doc.removeEventListener('pointerdown', context, true);
    commandRegistry.clearContext(doc);
  };
}

let mounts = 0;
let uninstall: (() => void) | null = null;

/**
 * Listens for the whole document, always — not only while the task page is on screen: the shell's own tabs need their
 * shortcuts too (the palette and settings … used to go dead on 通讯录). Which commands answer while the task page is hidden is the
 * registry's call. Mounted by the shell and by the task page (which also runs standalone); the listeners go in once.
 */
export const KeyboardDispatcher = observer(function KeyboardDispatcher() {
  overrides = useShortcutOverrides();
  useEffect(() => {
    if (mounts++ === 0) uninstall = install();
    return () => {
      if (--mounts === 0) { uninstall?.(); uninstall = null; }
    };
  }, []);
  return null;
});
