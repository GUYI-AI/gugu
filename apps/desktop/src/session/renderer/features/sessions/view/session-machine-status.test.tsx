// @vitest-environment jsdom
import { act, type ReactElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SurfaceShownContext } from '@/lib/retainedSurface';
import { SessionMachineStatus } from './session-machine-status';

type OpenChange = (open: boolean, details: { reason: string }) => void;
const popover = vi.hoisted(() => ({
  open: false,
  onOpenChange: undefined as OpenChange | undefined,
  finalFocus: undefined as (() => HTMLElement | boolean) | undefined,
  container: null as HTMLElement | null,
}));
vi.mock('@/components/ui/Popover', () => ({
  Popover: {
    Root: ({ open, onOpenChange, children }: { open: boolean; onOpenChange: OpenChange; children: ReactNode }) => {
      popover.open = open;
      popover.onOpenChange = onOpenChange;
      return children;
    },
    Trigger: ({ children }: { children: ReactNode }) => <button>{children}</button>,
    Portal: ({ container, children }: { container: HTMLElement | null; children: ReactNode }) => {
      popover.container = container;
      return children;
    },
    Positioner: ({ children }: { children: ReactNode }) => children,
    Popup: ({ finalFocus, children }: { finalFocus: () => HTMLElement | boolean; children: ReactNode }) => {
      popover.finalFocus = finalFocus;
      return children;
    },
    Close: ({ render }: { render: ReactElement }) => render,
    Title: ({ children }: { children: ReactNode }) => children,
  },
}));
vi.mock('@/components/settings/DeviceRecoveryStatus', () => ({ DeviceRecoveryStatus: () => null }));
vi.mock('@/components/settings/DeviceRecoveryPanel', () => ({ DeviceRecoveryPanel: () => null }));
vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: (key: string) => key }) }));
vi.mock('react-i18next', async original => ({ ...await original<object>(), useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../session-view-context', () => ({ useSessionViewContext: () => ({ projectId: 'project', sessionId: 'task' }) }));
vi.mock('@renderer/app/aux-layers', () => ({ auxLayerOf: (doc: Document) => doc.querySelector('[data-popup-layer]') }));
vi.mock('@renderer/lib/machine-routing', () => ({ machineRegistry: { machineOf: () => 'host' } }));
vi.mock('@renderer/features/remote-hosts/remote-hosts-store', () => ({
  remoteHostsStore: {
    device: () => ({ directTerminal: true, viaTunnel: false, label: 'Remote machine' }),
    connectionState: () => 'reconnecting',
    hosts: new Map(),
  },
}));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  popover.open = false;
  popover.onOpenChange = undefined;
  popover.finalFocus = undefined;
  popover.container = null;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.getSelection()?.removeAllRanges();
  host.remove();
  vi.unstubAllGlobals();
});

async function render(shown = true) {
  await act(async () => root.render(<SurfaceShownContext.Provider value={shown}>
    <div data-popup-layer />
    <div data-screen-block>
      <div data-session-chat-session-id="task"><div data-testid="prompt-editor">A saved draft</div></div>
      <SessionMachineStatus />
    </div>
    <div data-outside>Outside</div>
  </SurfaceShownContext.Provider>));
}
function select(element: HTMLElement, start: number, end: number) {
  const range = document.createRange();
  range.setStart(element.firstChild!, start);
  range.setEnd(element.firstChild!, end);
  const selection = document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}
async function change(open: boolean, reason: string) {
  await act(async () => popover.onOpenChange?.(open, { reason }));
}

it('returns Escape to the same task composer and restores the saved selection', async () => {
  await render();
  const editor = host.querySelector<HTMLElement>('[data-testid="prompt-editor"]')!;
  const outside = host.querySelector<HTMLElement>('[data-outside]')!;
  select(editor, 2, 7);
  await change(true, 'trigger-press');
  expect(popover.open).toBe(true);
  expect(popover.container).toBe(host.querySelector('[data-popup-layer]'));
  select(outside, 0, 3);
  await change(false, 'escape-key');

  expect(popover.finalFocus?.()).toBe(editor);
  expect(document.getSelection()?.toString()).toBe('saved');
});

it('preserves the outside selection when the user dismisses by clicking away', async () => {
  await render();
  select(host.querySelector<HTMLElement>('[data-testid="prompt-editor"]')!, 2, 7);
  await change(true, 'trigger-press');
  select(host.querySelector<HTMLElement>('[data-outside]')!, 0, 3);
  await change(false, 'outside-press');

  expect(popover.finalFocus?.()).toBe(true);
  expect(document.getSelection()?.toString()).toBe('Out');
});

it('closes when its task surface is hidden and stays closed when shown again', async () => {
  await render();
  await change(true, 'trigger-press');
  expect(popover.open).toBe(true);
  await render(false);
  expect(popover.open).toBe(false);
  await render(true);
  expect(popover.open).toBe(false);
});
