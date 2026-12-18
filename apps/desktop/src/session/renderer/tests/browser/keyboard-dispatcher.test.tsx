import { act } from 'react';
import { parseHotkey } from '@tanstack/hotkeys';
import { isMacHost } from '@shared/host-os';
import { UiPortalContainerProvider } from '@gugu/session-ui/react/primitives';
import { createPortal } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { userEvent } from '@vitest/browser/context';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dispatchKey, KeyboardDispatcher } from '@renderer/lib/commands/keyboard-dispatcher';
import { registerKeyLayer } from '@renderer/lib/commands/key-layers';
import { commandRegistry } from '@renderer/lib/commands/registry';
import type { CommandProvider } from '@renderer/lib/commands/types';
import { useCommandProvider } from '@renderer/lib/commands/use-command-provider';
import { setAuxLayer } from '@renderer/app/aux-layers';
import { setEmbedVisible } from '@renderer/lib/portal-container';
import { useTabShortcuts } from '@renderer/features/tabs/hooks/useTabShortcuts';
import { createTabProvider, createTabRegistry } from '@renderer/features/tabs/core/tab-provider-registry';
import { PaneStore } from '@renderer/features/tabs/pane-store';
import { dismissOpenModal } from '@renderer/lib/modal/modal-open';
import { bridgeHotkeys } from '@renderer/lib/aux-document';
import { getEffectiveHotkey } from '@shared/effective-hotkey';
import type { CommandId } from '@shared/commands';

const saved = vi.hoisted(() => ({ keyboard: {} as import('@shared/effective-hotkey').ShortcutOverrides }));
vi.mock('@renderer/features/settings/use-app-settings-key', async () => { const { fakeAppSettings } = await import('../../../../../../../tests/support/appSettingsDouble'); return { useAppSettingsKey: () => fakeAppSettings(saved.keyboard) } });

// The task page runs inside an open shadow root in the gugu shell; these cases put the focused element there too.
let root: Root;
let container: HTMLDivElement;
let shadow: ShadowRoot;
const disposers: Array<() => void> = [];
const provide = (provider: CommandProvider) => { disposers.push(commandRegistry.register(provider)); };

beforeEach(async () => {
  container = document.createElement('div');
  document.body.append(container);
  const host = document.createElement('div');
  document.body.append(host);
  shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = '<div id="editor" contenteditable="true" style="min-height:20px"></div><div id="pane" tabindex="0">pane</div>';
  root = createRoot(container);
  await act(async () => root.render(<KeyboardDispatcher />));
});

afterEach(async () => {
  saved.keyboard = {};
  disposers.splice(0).forEach((dispose) => dispose());
  setEmbedVisible(true);
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

const modKey = isMacHost() ? 'Meta' : 'Control';
const pressMod = (key: string) => userEvent.keyboard(`{${modKey}>}${key}{/${modKey}}`);
const focus = (id: string) => (shadow.getElementById(id) as HTMLElement).focus();

function sendShortcut(target: Document, binding: NonNullable<ReturnType<typeof getEffectiveHotkey>>): KeyboardEvent {
  const { key, alt, ctrl, meta, shift } = parseHotkey(binding, isMacHost() ? 'mac' : 'windows');
  const event = new KeyboardEvent('keydown', {
    key: key.length === 1 ? (shift ? key.toUpperCase() : key.toLowerCase()) : key,
    view: target.defaultView, bubbles: true, cancelable: true,
    altKey: alt, ctrlKey: ctrl, metaKey: meta, shiftKey: shift,
  });
  target.body.dispatchEvent(event);
  return event;
}

describe('typing in the task page keeps its keys (shadow root)', () => {
  it('a bare / Alt chord does not fire while typing in a field inside the shadow root, and does on a non-field', async () => {
    saved.keyboard = { 'session.sideSession': 'Alt+Y' };
    await act(async () => root.render(<KeyboardDispatcher key="alt" />));
    const prev = vi.fn();
    provide({ scopeId: 'session', getCommands: () => [{ id: 'session.sideSession', execute: prev }] });
    focus('editor');
    await userEvent.keyboard('{Alt>}y{/Alt}');
    expect(prev).not.toHaveBeenCalled();
    focus('pane');
    await userEvent.keyboard('{Alt>}y{/Alt}');
    expect(prev).toHaveBeenCalledOnce();
  });
});

describe('only an enabled command takes the key', () => {
  it('notifies a capture control once, including when the key bubbles past it', async () => {
    const pane = shadow.getElementById('pane')!;
    pane.dataset.keyCapture = '';
    const owners: Array<CommandId | undefined> = [];
    disposers.push(registerKeyLayer((event, owner) => {
      if (event.key === 'ArrowRight') owners.push(owner);
    }));
    focus('pane');
    await userEvent.keyboard('{ArrowRight}');
    expect(owners).toEqual([undefined]);
    saved.keyboard = { 'app.navigateForward': 'Alt+ArrowRight' };
    const forward = vi.fn();
    provide({ scopeId: 'app', getCommands: () => [{ id: 'app.navigateForward', execute: forward }] });
    await act(async () => root.render(<KeyboardDispatcher key="forward" />));
    await userEvent.keyboard('{Alt>}{ArrowRight}{/Alt}');
    expect(forward).toHaveBeenCalledOnce();
    expect(owners).toEqual([undefined, 'app.navigateForward']);
  });

  it('an explicitly disabled command leaves Mod+K alone', async () => {
    provide({ scopeId: 'app', getCommands: () => [{ id: 'app.quickSwitcher', enabled: false, execute: vi.fn() }] });
    const below = vi.fn((event: KeyboardEvent) => event.defaultPrevented);
    const onKey = (event: KeyboardEvent) => { if (event.key === 'k') below(event); };
    window.addEventListener('keydown', onKey);
    focus('pane');
    await pressMod('k');
    window.removeEventListener('keydown', onKey);
    expect(below).toHaveBeenCalledOnce();
    expect(below.mock.results[0]!.value).toBe(false);
  });

  it('a command that acts takes the key', async () => {
    const open = vi.fn();
    provide({ scopeId: 'app', getCommands: () => [{ id: 'app.quickSwitcher', execute: open }] });
    const below = vi.fn();
    const onKey = (event: KeyboardEvent) => { if (event.key === 'k') below(); };
    window.addEventListener('keydown', onKey);
    focus('pane');
    await pressMod('k');
    window.removeEventListener('keydown', onKey);
    expect(open).toHaveBeenCalledOnce();
    expect(below).not.toHaveBeenCalled();
  });
});

describe('while the task page is hidden behind another shell tab', () => {
  it('shell commands and shell surfaces still answer; task-page-only commands stand down', async () => {
    const settings = vi.fn();
    const closeTab = vi.fn();
    const contactsFind = vi.fn();
    provide({ scopeId: 'app', getCommands: () => [{ id: 'app.settings', execute: settings }] });
    provide({ scopeId: 'session-sub', getCommands: () => [{ id: 'session.tabClose', execute: closeTab }] });
    provide({ scopeId: 'session-sub', surface: 'shell', getCommands: () => [{ id: 'app.find', execute: contactsFind }] });
    await act(async () => setEmbedVisible(false));
    focus('pane');
    await pressMod(',');
    await pressMod('w');
    await pressMod('f');
    expect(settings).toHaveBeenCalledOnce();
    expect(closeTab).not.toHaveBeenCalled();
    expect(contactsFind).toHaveBeenCalledOnce();
  });
});

describe('the registry', () => {
  it('pauses nest: shortcuts resume only when the last holder lets go', async () => {
    const settings = vi.fn();
    provide({ scopeId: 'app', getCommands: () => [{ id: 'app.settings', execute: settings }] });
    const first = commandRegistry.pauseShortcuts();
    const second = commandRegistry.pauseShortcuts();
    first();
    first();
    focus('pane');
    await pressMod(',');
    expect(settings).not.toHaveBeenCalled();
    second();
    await pressMod(',');
    expect(settings).toHaveBeenCalledOnce();
  });

  it('keeps a non-tab command in the shell on non-Mac terminals', async () => {
    saved.keyboard = { 'app.library': 'Control+Y' };
    await act(async () => root.render(<KeyboardDispatcher key="shell" />));
    const openMarket = vi.fn();
    provide({ scopeId: 'app', getCommands: () => [{ id: 'app.library', execute: openMarket }] });
    const terminal = shadow.getElementById('editor')!;
    const consume = vi.fn((event: KeyboardEvent) => {
      const claimed = dispatchKey(event, 'terminal');
      event.stopPropagation();
      return claimed;
    });
    terminal.addEventListener('keydown', consume);
    focus('editor');
    await userEvent.keyboard('{Control>}y{/Control}');
    expect(openMarket).toHaveBeenCalledTimes(isMacHost() ? 1 : 0);
    expect(consume.mock.results.some(result => result.value)).toBe(isMacHost());
    terminal.removeEventListener('keydown', consume);
    focus('pane');
    await userEvent.keyboard('{Control>}y{/Control}');
    expect(openMarket).toHaveBeenCalledTimes(isMacHost() ? 2 : 1);
  });

  it('a terminal gives up F6 and Shift+Escape on every platform, and keeps Ctrl+[ and Ctrl+]', async () => {
    saved.keyboard = { vimNavigation: true };
    await act(async () => root.render(<KeyboardDispatcher key="vim" />));
    const next = vi.fn(), previous = vi.fn(), composer = vi.fn();
    provide({ scopeId: 'app', getCommands: () => [
      { id: 'app.focusNextPane', execute: next }, { id: 'app.focusPreviousPane', execute: previous }, { id: 'session.focusComposer', execute: composer },
    ] });
    const terminal = shadow.getElementById('editor')!;
    terminal.addEventListener('keydown', event => { dispatchKey(event, 'terminal'); event.stopPropagation(); });
    focus('editor');
    await userEvent.keyboard('{Control>}]{/Control}{Control>}[[{/Control}');
    expect([next.mock.calls.length, previous.mock.calls.length]).toEqual([0, 0]);
    await userEvent.keyboard('{F6}{Shift>}{F6}{/Shift}{Shift>}{Escape}{/Shift}');
    expect([next.mock.calls.length, previous.mock.calls.length, composer.mock.calls.length]).toEqual([1, 1, 1]);
  });

  it('a question mark on a sidebar row opens the shortcuts', async () => {
    const help = vi.fn();
    provide({ scopeId: 'session', getCommands: () => [{ id: 'app.showKeyboardShortcuts', execute: help }] });
    const row = shadow.appendChild(document.createElement('section')).appendChild(document.createElement('button'));
    row.parentElement!.dataset.innerSidebarSection = 'agents';
    row.focus();
    await userEvent.keyboard('?');
    expect(help).toHaveBeenCalledOnce();
  });

  it('lets a rebound tab command leave the terminal and keeps its disabled alias inside', async () => {
    saved.keyboard = { 'session.tabPrev': 'Control+Y', 'session.tabNext': null };
    await act(async () => root.render(<KeyboardDispatcher key="rebound" />));
    const previous = vi.fn();
    const next = vi.fn();
    provide({ scopeId: 'session-sub', getCommands: () => [
      { id: 'session.tabPrev', execute: previous }, { id: 'session.tabNext', execute: next },
    ] });
    const terminal = shadow.getElementById('editor')!;
    terminal.addEventListener('keydown', event => {
      dispatchKey(event, 'terminal');
      event.stopPropagation();
    });
    focus('editor');
    await userEvent.keyboard('{Control>}y{/Control}');
    expect(previous).toHaveBeenCalledOnce();
    await userEvent.keyboard('{Control>}{Tab}{/Control}');
    expect(next).not.toHaveBeenCalled();
  });

  it('Ctrl+Tab is the next tab', async () => {
    const next = vi.fn();
    provide({ scopeId: 'session-sub', getCommands: () => [{ id: 'session.tabNext', execute: next }] });
    focus('editor');
    await userEvent.keyboard('{Control>}{Tab}{/Control}');
    expect(next).toHaveBeenCalledOnce();
  });
});

describe('⌘W over a modal', () => {
  function Pane({ close, empty }: { close: () => void; empty?: boolean }) {
    useTabShortcuts({ activeTabId: empty ? undefined : 'tool', activeTabFixed: false,
      setNextTabActive: vi.fn(), setPreviousTabActive: vi.fn(), closeActiveTab: close });
    return null;
  }

  it('the pane keeps its tab while a modal is up; without one it closes it', async () => {
    const close = vi.fn();
    const paneRoot = createRoot(document.body.appendChild(document.createElement('div')));
    await act(async () => paneRoot.render(<Pane close={close} />));
    const sheet = document.body.appendChild(Object.assign(document.createElement('div'), { tabIndex: -1 }));
    sheet.setAttribute('aria-modal', 'true');
    expect(commandRegistry.dispatch('session.tabClose')).toBe(false);
    expect(close).not.toHaveBeenCalled();
    sheet.remove();
    expect(commandRegistry.dispatch('session.tabClose')).toBe(true);
    expect(close).toHaveBeenCalledOnce();
    // a pane with no tab left has nothing to do with ⌘W: the key goes on to the next answer (the window)
    await act(async () => paneRoot.render(<Pane close={close} empty />));
    expect(commandRegistry.dispatch('session.tabClose')).toBe(false);
    await act(async () => paneRoot.unmount());
  });

  it('dismissing the modal is its own Escape, delivered where the focus is', async () => {
    const sheet = document.body.appendChild(document.createElement('div'));
    sheet.setAttribute('aria-modal', 'true');
    const field = sheet.appendChild(document.createElement('input'));
    const escape = vi.fn((event: KeyboardEvent) => event.key);
    sheet.addEventListener('keydown', escape);
    field.focus();
    dismissOpenModal();
    expect(escape).toHaveBeenCalledOnce();
    expect(escape.mock.results[0]!.value).toBe('Escape');
  });
});

describe('the shared Close shortcut across windows', () => {
  it('consumes a matched key even when its action has no effect', async () => {
    const tab = vi.fn(() => false);
    const close = vi.fn();
    provide({ scopeId: 'session-sub', getCommands: () => [{ id: 'session.tabClose', execute: tab }] });
    provide({ scopeId: 'app', getCommands: () => [{ id: 'app.closeWindow', execute: close }] });
    expect(sendShortcut(document, getEffectiveHotkey('session.tabClose', {})!).defaultPrevented).toBe(true);
    expect(tab).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
  });

  it('closes the focused pop-out while the main window still gives its tab priority', async () => {
    const closeTab = vi.fn();
    const closeWindow = vi.fn();
    provide({ scopeId: 'session-sub', getCommands: () => [{ id: 'session.tabClose', execute: closeTab }] });
    provide({ scopeId: 'app', getCommands: () => [{ id: 'app.closeWindow', execute: closeWindow }] });

    const frame = document.body.appendChild(document.createElement('iframe'));
    const popOut = frame.contentWindow!;
    const disconnect = bridgeHotkeys(popOut.document);
    try {
      popOut.document.body.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'w', bubbles: true, cancelable: true,
        metaKey: modKey === 'Meta', ctrlKey: modKey === 'Control',
      }));
      expect(closeWindow).toHaveBeenCalledOnce();
      expect(closeTab).not.toHaveBeenCalled();

      focus('pane');
      await pressMod('w');
      expect(closeTab).toHaveBeenCalledOnce();
      expect(closeWindow).toHaveBeenCalledOnce();
    } finally {
      disconnect();
      frame.remove();
    }
  });

  it('lets a pop-out close over a fixed conversation after its own closable tab is gone', async () => {
    const provider = (kind: string) => createTabProvider({
      kind,
      resourceKey: () => kind,
      initialize: () => ({ dispose() {} }),
      dispose() {},
      fixed: kind === 'chat' ? true : undefined,
      TabBarItem: () => null,
      TabBarItemDragPreview: () => null,
      TabContent: () => null,
    });
    const pane = new PaneStore(createTabRegistry([provider('chat'), provider('tool')]), { viewId: 'pop-out' });
    pane.open('chat', {});
    pane.open('tool', {}, { intent: 'newTab' });
    function PopOutPane() {
      useTabShortcuts(pane);
      return null;
    }
    const closeWindow = vi.fn();
    provide({ scopeId: 'app', getCommands: () => [{ id: 'app.closeWindow', execute: closeWindow }] });
    const frame = document.body.appendChild(document.createElement('iframe'));
    const popOut = frame.contentDocument!;
    const stopLayer = setAuxLayer(popOut, popOut.body, popOut.body);
    const disconnect = bridgeHotkeys(popOut);
    try {
      await act(async () => root.render(<>
        <KeyboardDispatcher />
        {createPortal(<UiPortalContainerProvider value={popOut.body}><PopOutPane /></UiPortalContainerProvider>, popOut.body)}
      </>));
      const binding = getEffectiveHotkey('session.tabClose', {})!;
      sendShortcut(popOut, binding);
      expect(pane.activeEntry?.kind).toBe('chat');
      expect(closeWindow).not.toHaveBeenCalled();
      sendShortcut(popOut, binding);
      expect(closeWindow).toHaveBeenCalledOnce();
      expect(pane.activeEntry?.kind).toBe('chat');
      pane.closeActiveTab();
      expect(pane.activeEntry?.kind).toBe('chat');
    } finally {
      await act(async () => root.render(<KeyboardDispatcher />));
      pane.dispose();
      disconnect();
      stopLayer();
      frame.remove();
    }
  });
});

it('keeps the main focused pane shortcuts out of a pop-out', async () => {
  const pane = {
    activeTabId: 'tool', activeTabFixed: false,
    setNextTabActive: vi.fn(), setPreviousTabActive: vi.fn(), closeActiveTab: vi.fn(),
    reopenClosedTab: vi.fn(),
  };
  function MainPane() {
    useTabShortcuts(pane, { focused: true });
    return null;
  }
  await act(async () => root.render(<><KeyboardDispatcher /><MainPane /></>));
  // The other session-sub handlers registered by the full-width chat workspace and its focused tool pane.
  const workspaceCommands = [
    'session.fullscreenTab', 'session.splitPane', 'app.navigateBack', 'app.navigateForward',
    'session.openAddMenu', 'session.openBrowser', 'session.sidebarFiles',
  ] as const;
  provide({ scopeId: 'session-sub', getCommands: () => workspaceCommands.map(id => ({ id, execute: vi.fn() })) });
  const frame = document.body.appendChild(document.createElement('iframe'));
  const popup = frame.contentDocument!;
  const disconnect = bridgeHotkeys(popup);
  try {
    const bindings = commandRegistry.commandsFor(document).flatMap(({ id }) => id.startsWith('extension:') ? [] : [id as CommandId]);
    expect(bindings).toHaveLength(11);
    const intercepted = () => bindings.filter(id => {
      const binding = getEffectiveHotkey(id, saved.keyboard);
      return binding !== null && sendShortcut(popup, binding).defaultPrevented;
    });
    const defaults = intercepted();
    saved.keyboard = { 'session.sidebarFiles': 'Mod+2', 'session.openBrowser': 'Mod+Shift+B' };
    await act(async () => root.render(<><KeyboardDispatcher key="own" /><MainPane /></>));
    expect({ defaults, withOwnBindings: intercepted() }).toEqual({ defaults: [], withOwnBindings: [] });
  } finally {
    disconnect();
    frame.remove();
  }
});

it('dispatches a tab shortcut to the pane mounted in the pop-out', async () => {
  const mainNext = vi.fn();
  const popOutNext = vi.fn();
  function Tabs({ next }: { next: () => void }) {
    useCommandProvider({
      scopeId: 'session-sub',
      isActive: element => element?.hasAttribute('data-test-tabs') === true,
      getCommands: () => [{ id: 'session.tabNext', execute: next }],
    });
    return <button data-test-tabs="">Tabs</button>;
  }
  const frame = document.body.appendChild(document.createElement('iframe'));
  const popOut = frame.contentDocument!;
  const stopLayer = setAuxLayer(popOut, popOut.body, popOut.body);
  const disconnect = bridgeHotkeys(popOut);
  try {
    await act(async () => root.render(<>
      <KeyboardDispatcher />
      <Tabs next={mainNext} />
      {createPortal(<UiPortalContainerProvider value={popOut.body}>
        <Tabs next={popOutNext} />
      </UiPortalContainerProvider>, popOut.body)}
    </>));
    const binding = getEffectiveHotkey('session.tabNext', {})!;
    container.querySelector('button')!.focus();
    expect(sendShortcut(document, binding).defaultPrevented).toBe(true);
    expect(mainNext).toHaveBeenCalledOnce();
    await act(async () => setEmbedVisible(false));
    popOut.querySelector('button')!.focus();
    expect(sendShortcut(popOut, binding).defaultPrevented).toBe(true);
    expect(popOutNext).toHaveBeenCalledOnce();
    expect(mainNext).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.render(<KeyboardDispatcher />));
    disconnect();
    stopLayer();
    frame.remove();
  }
});
