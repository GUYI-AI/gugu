// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { handleTerminalKeyboardExit } from '@renderer/lib/pty/terminal-keyboard-exit';
import { SessionKeyboardNavListener } from './session-keyboard-nav-listener';

const { focusComposer, nav } = vi.hoisted(() => ({
  focusComposer: vi.fn(),
  nav: {
    clearPendingArchive: vi.fn(),
    expandProjectOrFocusComposer: vi.fn(() => true),
    leaveComposer: vi.fn(() => true),
    syncFocusFromElement: vi.fn(),
  },
}));
vi.mock('./session-keyboard-nav', () => ({ focusSessionComposer: focusComposer, sessionKeyboardNav: nav }));
vi.mock('@renderer/lib/modal/modal-store', () => ({ modalStore: { isOpen: false } }));
vi.mock('@renderer/lib/commands/use-command-provider', () => ({ useCommandProvider: vi.fn() }));
vi.mock('@renderer/lib/commands/registry', () => ({ commandRegistry: { dispatch: vi.fn() } }));
vi.mock('@renderer/lib/hooks/useKeyboardShortcuts', async () => ({
  ...(await import('@shared/effective-hotkey')),
  useShortcutOverrides: () => ({}),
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
  expect(focusComposer).toHaveBeenCalledOnce();
  expect(nav.clearPendingArchive).toHaveBeenCalledOnce();
  expect(press(sidebar, 'ArrowRight').defaultPrevented).toBe(true);
  expect(nav.expandProjectOrFocusComposer).toHaveBeenCalledOnce();
});

it('handles a composer Escape already prevented by the editor', () => {
  const editor = host.querySelector('[data-testid="prompt-editor"]')!;
  editor.addEventListener('keydown', event => event.preventDefault());

  expect(press(editor, 'ArrowRight').defaultPrevented).toBe(true);
  expect(nav.expandProjectOrFocusComposer).not.toHaveBeenCalled();
  expect(nav.clearPendingArchive).not.toHaveBeenCalled();
  expect(press(editor, 'Escape').defaultPrevented).toBe(true);
  expect(nav.leaveComposer).toHaveBeenCalledOnce();
});

it('lets the terminal leave on its chord until the listener unmounts', async () => {
  const chord = () => new KeyboardEvent('keydown', { key: 'ArrowLeft', code: 'ArrowLeft', altKey: true });
  const sidebar = host.querySelector('button')!;
  const modal = document.createElement('div');
  modal.setAttribute('aria-modal', 'true');
  host.append(modal);
  expect(handleTerminalKeyboardExit(chord())).toBe(false);
  expect(nav.leaveComposer).not.toHaveBeenCalled();
  modal.remove();
  expect(handleTerminalKeyboardExit(chord())).toBe(true);

  await act(async () => root.render(<button type="button">Still mounted</button>));
  host.querySelector('button')!.focus();
  expect(nav.syncFocusFromElement).not.toHaveBeenCalled();
  expect(press(host, 'ArrowRight').defaultPrevented).toBe(false);
  expect(handleTerminalKeyboardExit(chord())).toBe(false);
  expect(nav.leaveComposer).toHaveBeenCalledOnce();
  expect(sidebar.isConnected).toBe(false);
});
