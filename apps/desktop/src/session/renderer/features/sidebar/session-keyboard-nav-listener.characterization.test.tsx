// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { KeyboardDispatcher } from '@renderer/lib/commands/keyboard-dispatcher';
import { SessionKeyboardNavListener } from './session-keyboard-nav-listener';

const { regions, nav, saved } = vi.hoisted(() => ({
  saved: { keyboard: { vimNavigation: true } as import('@shared/effective-hotkey').ShortcutOverrides },
  regions: { focusComposer: vi.fn(), leaveComposer: vi.fn(() => true), regionKey: vi.fn(() => false), keyboardSidebarRow: vi.fn((): HTMLElement | null => null) },
  nav: {
    clearPendingArchive: vi.fn(),
    target: { kind: 'conversation' } as { kind: string } | null,
    togglePin: vi.fn(),
    pressArchive: vi.fn(),
    startRename: vi.fn(),
    syncFocusFromElement: vi.fn(),
  },
}));
vi.mock('./session-keyboard-nav', () => ({ sessionKeyboardNav: nav }));
vi.mock('@renderer/app/keyboard-regions', () => regions);
vi.mock('@renderer/lib/modal/modal-store', () => ({ modalStore: { isOpen: false } }));
vi.mock('@renderer/lib/hooks/useKeyboardShortcuts', async (load) => ({
  ...await load<object>(),
  useShortcutOverrides: () => saved.keyboard,
}));
vi.mock('@renderer/lib/portal-container', () => ({ isEmbedVisible: () => true, subscribeEmbedVisibility: () => () => {} }));
vi.mock('@/platform/desktopIpc', () => ({ desktopIpc: () => null }));
vi.mock('@/hooks/useSessionpageReveal', () => ({ revealSessionpage: vi.fn() }));

let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.clearAllMocks();
  saved.keyboard = { vimNavigation: true };
  nav.target = { kind: 'conversation' };
  regions.keyboardSidebarRow.mockReturnValue(null);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(<><KeyboardDispatcher /><SessionKeyboardNavListener /><button type="button">Sidebar</button><div contentEditable data-testid="prompt-editor" /></>);
  });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function press(target: Element, key: string, extra: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true, ...extra });
  target.dispatchEvent(event);
  return event;
}

it('hands typing to the composer without consuming it and claims a handled navigation chord', () => {
  const sidebar = host.querySelector('button')!;
  sidebar.focus();
  expect(nav.syncFocusFromElement).toHaveBeenCalledWith(sidebar);

  expect(press(sidebar, 'a').defaultPrevented).toBe(false);
  expect(regions.focusComposer).toHaveBeenCalledOnce();
  expect(nav.clearPendingArchive).toHaveBeenCalledOnce();
});

it('leaves a letter to the row the keyboard stands on', () => {
  regions.regionKey.mockReturnValueOnce(true);
  press(host.querySelector('button')!, 'a');
  expect(regions.focusComposer).not.toHaveBeenCalled();
});

it('handles a composer Escape already prevented by the editor', () => {
  const editor = host.querySelector('[data-testid="prompt-editor"]')!;
  editor.addEventListener('keydown', event => event.preventDefault());

  expect(press(editor, 'ArrowRight').defaultPrevented).toBe(true);
  expect(regions.leaveComposer).not.toHaveBeenCalled();
  expect(press(editor, 'Escape').defaultPrevented).toBe(true);
  expect(regions.leaveComposer).toHaveBeenCalledOnce();
});

it('pins the topic the keyboard stands on through its own button, not the open agent', () => {
  const row = host.appendChild(document.createElement('div'));
  row.setAttribute('role', 'listitem');
  row.innerHTML = '<button data-topic-row="t"></button><button data-row-action="pin"></button>';
  const pin = vi.fn();
  row.querySelector('[data-row-action]')!.addEventListener('click', pin);
  const topic = row.querySelector<HTMLElement>('[data-topic-row]')!;
  regions.keyboardSidebarRow.mockReturnValue(topic);
  const mac = navigator.platform.includes('Mac');
  press(topic, 'p', { code: 'KeyP', ctrlKey: mac, altKey: !mac });
  expect(pin).toHaveBeenCalledOnce();
  expect(nav.togglePin).not.toHaveBeenCalled();
});

const actionKey = (target: Element, key: string) => press(target, key, {
  code: 'Key' + key.toUpperCase(), ctrlKey: navigator.platform.includes('Mac'), altKey: !navigator.platform.includes('Mac'),
});

it.each(['nav', 'composer-empty', 'composer-text'])('dispatches the allowed row actions once in %s', context => {
  const node = host.querySelector(context === 'nav' ? 'button' : '[data-testid="prompt-editor"]')!;
  if (context === 'composer-text') node.textContent = 'draft';
  for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']) {
    expect(press(node, key).defaultPrevented).toBe(false);
    expect(press(node, key, { metaKey: true }).defaultPrevented).toBe(false);
  }
  expect(actionKey(node, 'r').defaultPrevented).toBe(true);
  expect(actionKey(node, 'p').defaultPrevented).toBe(true);
  expect(nav.startRename).toHaveBeenCalledOnce();
  expect(nav.togglePin).toHaveBeenCalledOnce();
  expect(actionKey(node, 'x').defaultPrevented).toBe(context !== 'composer-text');
  expect(nav.pressArchive).toHaveBeenCalledTimes(context === 'composer-text' ? 0 : 1);
  expect(press(node, 'Escape').defaultPrevented).toBe(context !== 'nav');
  expect(regions.leaveComposer).toHaveBeenCalledTimes(context === 'nav' ? 0 : 1);
});

it('leaves composition and native editing shortcuts without an agent to the editor', () => {
  const editor = host.querySelector('[data-testid="prompt-editor"]')!;
  for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'Escape', 'Enter']) {
    expect(press(editor, key, { isComposing: true }).defaultPrevented).toBe(false);
  }
  nav.target = null;
  expect(actionKey(editor, 'p').defaultPrevented).toBe(false);
  expect(actionKey(editor, 'r').defaultPrevented).toBe(false);
  expect(nav.startRename).not.toHaveBeenCalled();
  expect(nav.togglePin).not.toHaveBeenCalled();
  expect(regions.leaveComposer).not.toHaveBeenCalled();
});

it('matches the new shortcut and stops matching a disabled one', async () => {
  async function change(key: string | null) {
    saved.keyboard = { 'session.rename': key };
    await act(async () => root.render(<><KeyboardDispatcher key={key} /><SessionKeyboardNavListener /><button>Row</button></>));
    return host.querySelector('button')!;
  }
  const row = await change('Control+E');
  expect(actionKey(row, 'r').defaultPrevented).toBe(false);
  expect(press(row, 'e', { ctrlKey: true, code: 'KeyE' }).defaultPrevented).toBe(true);
  expect(actionKey(await change(null), 'r').defaultPrevented).toBe(false);
  expect(nav.startRename).toHaveBeenCalledOnce();
});
