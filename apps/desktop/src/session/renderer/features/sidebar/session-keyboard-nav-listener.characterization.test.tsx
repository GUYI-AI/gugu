// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SessionKeyboardNavListener } from './session-keyboard-nav-listener';

const { regions, nav } = vi.hoisted(() => ({
  regions: { focusComposer: vi.fn(), leaveComposer: vi.fn(() => true), regionKey: vi.fn(() => false), keyboardSidebarRow: vi.fn((): HTMLElement | null => null) },
  nav: {
    clearPendingArchive: vi.fn(),
    togglePin: vi.fn(() => true),
    syncFocusFromElement: vi.fn(),
  },
}));
vi.mock('./session-keyboard-nav', () => ({ sessionKeyboardNav: nav }));
vi.mock('@renderer/app/keyboard-regions', () => regions);
vi.mock('@renderer/lib/modal/modal-store', () => ({ modalStore: { isOpen: false } }));
vi.mock('@renderer/lib/commands/use-command-provider', () => ({ useCommandProvider: vi.fn() }));
vi.mock('@renderer/lib/commands/registry', () => ({ commandRegistry: { dispatch: vi.fn() } }));
vi.mock('@renderer/lib/hooks/useKeyboardShortcuts', async () => ({
  ...(await import('@shared/effective-hotkey')),
  useShortcutOverrides: () => ({ vimNavigation: true }),
}));
vi.mock('@renderer/lib/commands/keyboard-dispatcher', () => ({
  registerKeyLayer: (layer: (event: KeyboardEvent) => void) => {
    document.addEventListener('keydown', layer);
    return () => document.removeEventListener('keydown', layer);
  },
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(<><SessionKeyboardNavListener /><button type="button">Sidebar</button><div data-testid="prompt-editor" /></>);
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
