import { JSDOM } from 'jsdom';
import React, { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { followRendererSession } from '@/lib/replica';
import { SurfaceShownContext } from '@/lib/retainedSurface';
import { createPaneDimensionSink, PaneDimensionProvider } from '@renderer/features/tabs/pane-dimension-provider';
import { PaneSizingContextProvider } from './pane-sizing-context';
import type { TerminalContextMenuAction } from '@shared/events/appEvents';
import type { FrontendPty } from './pty';
import { usePty } from './use-pty';
import { notifyPtyOutput } from '../session-output-observers';
// project-selectors / open-web-link read the store through app-state-ref, which app-state binds when it loads;
// this test loaded app-state only through them, so load it here as before.
import '@renderer/lib/stores/app-state';

const resize = vi.hoisted(() => vi.fn());
const eventOn = vi.hoisted(() => vi.fn());
const sendInput = vi.hoisted(() => vi.fn());
const showTerminalContextMenu = vi.hoisted(() => vi.fn<(request: { requestId: string; selectionText: string }) => void>());
vi.mock('./send-terminal-input', () => ({ sendTerminalInput: sendInput }));
vi.mock('@renderer/lib/ipc', () => ({
  rpc: {
    pty: { resize },
    app: { showTerminalContextMenu },
    appSettings: { getWithMeta: async () => ({ value: {}, defaults: {}, overrides: {} }) },
  },
  events: { on: eventOn },
}));
vi.mock('@renderer/lib/commands/keyboard-dispatcher', () => ({ dispatchKey: () => false }));
vi.mock('@renderer/utils/logger', () => ({ log: { warn: vi.fn() } }));
vi.mock('./pty', () => ({ getFrontendPty: () => undefined, TERMINAL_PADDING_PX: 0 }));

let root: Root;
let dom: JSDOM;
let pty: FrontendPty;
let hostSize: number[];
let dataSubscriptions: number;
let handleInput: (data: string) => void;
type MenuReply = { requestId: string; action: TerminalContextMenuAction };
let contextMenuAction: ((payload: MenuReply) => void) | undefined;
let handleKey: (event: KeyboardEvent) => boolean;
const terminalPaste = vi.fn();
const terminalClear = vi.fn();
const terminalSelectAll = vi.fn();
const terminalUnmount = vi.fn();
const sink = createPaneDimensionSink();

function TerminalPane() {
  const container = useRef<HTMLDivElement>(null);
  usePty({ ptySessionId: 'remote-task', pty, mapShiftEnterToCtrlJ: true }, container);
  return <div ref={container} />;
}

async function show(shown: boolean) {
  await act(async () => root.render(
    <SurfaceShownContext.Provider value={shown}>
      <PaneDimensionProvider sink={sink}>
        <PaneSizingContextProvider ptySessionIds={['remote-task']}>
          <TerminalPane />
        </PaneSizingContextProvider>
      </PaneDimensionProvider>
    </SurfaceShownContext.Provider>
  ));
  await act(async () => vi.advanceTimersByTime(1_000));
}

async function focus(target: EventTarget, type: string) {
  await act(async () => { target.dispatchEvent(new dom.window.Event(type, { bubbles: type === 'focusin' })); });
  await act(async () => vi.advanceTimersByTime(1_000));
}

describe('terminal activation reasserts the visible pane grid', () => {
  beforeEach(() => {
  followRendererSession('SIGNED_IN', 'me');
    vi.useFakeTimers();
    dataSubscriptions = 0;
    sendInput.mockReset();
    showTerminalContextMenu.mockClear();
    terminalClear.mockClear();
    terminalSelectAll.mockClear();
    terminalUnmount.mockClear();
    contextMenuAction = undefined;
    eventOn.mockImplementation((channel: { name: string }, callback: (...args: [] | [MenuReply]) => void) => {
      if (channel.name === 'terminal-context-menu:action') {
        contextMenuAction = callback;
        return () => { contextMenuAction = undefined; };
      }
      if (channel.name !== 'pty:data') return () => {};
      dataSubscriptions += 1;
      return () => { dataSubscriptions -= 1; };
    });
    dom = new JSDOM('<div id="root"></div>');
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('navigator', { clipboard: { readText: async () => 'first\nsecond' } });
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(0), 16));
    vi.stubGlobal('cancelAnimationFrame', clearTimeout);
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const ownedContainer = document.createElement('div');
    pty = {
      ownedContainer,
      terminal: {
        cols: 100, rows: 30, options: {},
        _core: { _renderService: { dimensions: { css: { cell: { width: 10, height: 20 } } } } },
        attachCustomKeyEventHandler(handler: typeof handleKey) { handleKey = handler; },
        getSelection: () => 'selected output',
        hasSelection: () => true,
        selectAll: terminalSelectAll,
        paste: terminalPaste.mockImplementation((text: string) => handleInput('\x1b[200~' + text + '\x1b[201~')),
        onSelectionChange: () => ({ dispose() {} }),
        resize() {},
      },
      mount: (target: HTMLElement) => target.appendChild(ownedContainer),
      unmount: terminalUnmount.mockImplementation(() => ownedContainer.remove()),
      clear: terminalClear,
      attachInputHandler: (handler: (data: string) => void) => { handleInput = handler; return () => {}; },
      setTheme() {}, setShown() {},
    } as unknown as FrontendPty;
    hostSize = [];
    resize.mockReset().mockImplementation((_id: string, cols: number, rows: number) => { hostSize = [cols, rows]; });
    sink.setDimensions(1_000, 600);
    root = createRoot(document.getElementById('root')!);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
    dom.window.close();
  });

  it('restores a retained page after the host grid changed, with identical pane pixels', async () => {
    await show(true);
    expect(hostSize).toEqual([100, 30]);
    await show(false);
    hostSize = [80, 24];
    await show(true);
    expect(hostSize).toEqual([100, 30]);
  });

  it.each(['terminal', 'window'])('restores the host grid when the %s receives focus', async (target) => {
    await show(true);
    hostSize = [80, 24];
    await focus(target === 'terminal' ? pty.ownedContainer : window, target === 'terminal' ? 'focusin' : 'focus');
    expect(hostSize).toEqual([100, 30]);
  });

  it('does not let a hidden page resize its host on window focus', async () => {
    await show(true);
    await show(false);
    resize.mockClear();
    await focus(window, 'focus');
    expect(resize).not.toHaveBeenCalled();
  });
  it('does not keep a remote output subscription for startup detection while hidden', async () => {
    await show(true);
    await show(false);
    expect(dataSubscriptions).toBe(0);
  });

  it('suppresses focus reports until this terminal has produced live output', async () => {
    await show(true);
    handleInput('\x1b[I');
    expect(sendInput).not.toHaveBeenCalled();
    notifyPtyOutput('another-terminal', 'ready');
    handleInput('\x1b[O');
    expect(sendInput).not.toHaveBeenCalled();
    notifyPtyOutput('remote-task', 'ready');
    handleInput('\x1b[I');
    expect(sendInput).toHaveBeenLastCalledWith('remote-task', '\x1b[I');
  });

  it('uses the terminal paste API for clipboard text instead of raw PTY input', async () => {
    await show(true);
    pty.ownedContainer.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    const { requestId } = showTerminalContextMenu.mock.lastCall![0];
    await act(async () => contextMenuAction!({ requestId, action: 'paste' }));
    expect(terminalPaste).toHaveBeenCalledWith('first\nsecond');
    expect(sendInput).toHaveBeenCalledWith('remote-task', '\x1b[200~first\nsecond\x1b[201~');
  });

  it('accepts only the current native menu request and consumes each request once', async () => {
    await show(true);
    const openMenu = () => {
      pty.ownedContainer.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      const request = showTerminalContextMenu.mock.lastCall?.[0];
      if (!request) throw new Error('native menu request missing');
      expect(request.selectionText).toBe('selected output');
      return request.requestId;
    };

    const first = openMenu();
    const second = openMenu();
    expect(second).not.toBe(first);
    expect(contextMenuAction).toBeTypeOf('function');
    contextMenuAction?.({ requestId: first, action: 'clear' });
    expect(terminalClear).not.toHaveBeenCalled();
    contextMenuAction?.({ requestId: second, action: 'select-all' });
    contextMenuAction?.({ requestId: second, action: 'clear' });
    expect(terminalSelectAll).toHaveBeenCalledTimes(1);
    expect(terminalClear).not.toHaveBeenCalled();
  });

  it('maps Shift+Enter to a terminal line feed only while the terminal is unobstructed', async () => {
    await show(true);
    const shiftEnter = () => new dom.window.KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, cancelable: true });
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    document.body.appendChild(dialog);

    expect(handleKey(shiftEnter())).toBe(false);
    expect(sendInput).not.toHaveBeenCalled();

    dialog.remove();
    const unobstructed = shiftEnter();
    expect(handleKey(unobstructed)).toBe(false);
    expect(unobstructed.defaultPrevented).toBe(true);
    expect(sendInput).toHaveBeenCalledExactlyOnceWith('remote-task', '\x0a');
  });

  it('keeps an already reparented terminal in its new surface when the old surface unmounts', async () => {
    await show(true);
    const nextSurface = document.createElement('div');
    document.body.appendChild(nextSurface);
    nextSurface.appendChild(pty.ownedContainer);

    await act(async () => root.render(null));

    expect(terminalUnmount).not.toHaveBeenCalled();
    expect(nextSurface.firstChild).toBe(pty.ownedContainer);
    expect(contextMenuAction).toBeUndefined();
  });
});
