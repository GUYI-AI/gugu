// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EventDefinition } from '@shared/lib/ipc/events';
import {
  GROUP_FILE_NOT_OPENED,
} from '@shared/extensions/app-runtime-protocol';
import {
  menuCloseChannel,
  menuCloseHandlerChannel,
  sessionCancelBrowserAcquireChannel,
  sessionOpenBrowserInPaneChannel,
  sessionOpenBrowserInPaneResultChannel,
} from '@shared/events/appEvents';
import { setAuxLayer } from './aux-layers';
import { AppMenuEvents } from './app-menu-events';

type OpenBrowser = typeof import('@renderer/features/sessions/stores/open-file-in-file-editor').openHostRequestedBrowserInSessionWhenReady;
type OpenLink = typeof import('@/lib/guguLinks').openLink;
const host = vi.hoisted(() => ({
  subscriptions: new Map<string, (data: unknown) => void>(),
  emit: vi.fn<(name: string, data: unknown, topic?: string) => void>(),
  dispatch: vi.fn<(command: string) => boolean>(),
  openBrowser: vi.fn<OpenBrowser>(),
  openLink: vi.fn<OpenLink>(),
  navigate: vi.fn(),
  showModal: vi.fn(),
}));

vi.mock('@renderer/lib/ipc', async () => {
  const { createEventEmitter } = await import('@shared/lib/ipc/events');
  return {
    events: createEventEmitter({
      emit: host.emit,
      on: (name, handler) => {
        host.subscriptions.set(name, handler);
        return () => { host.subscriptions.delete(name); };
      },
    }),
    rpc: {},
  };
});
vi.mock('@renderer/lib/commands/registry', () => ({ commandRegistry: { dispatch: host.dispatch } }));
vi.mock('@/lib/guguLinks', () => ({ openLink: host.openLink }));
vi.mock('@renderer/lib/layout/navigation-provider', () => ({ useNavigate: () => ({ navigate: host.navigate }) }));
vi.mock('@renderer/lib/modal/modal-provider', () => ({ useShowModal: () => host.showModal }));
vi.mock('@renderer/features/sessions/stores/open-file-in-file-editor', () => ({
  openHostRequestedBrowserInSessionWhenReady: host.openBrowser,
  openHostRequestedAppInSessionWhenReady: vi.fn(),
  openHostRequestedFileInSessionWhenReady: vi.fn(),
  manageSessionTabsWhenReady: vi.fn(),
}));
vi.mock('@renderer/features/sessions/stores/session-pane-tabs', () => ({ readSessionPaneTabs: () => [] }));
vi.mock('@renderer/features/sessions/workspace-backend/machine-preview-reads', () => ({ answerMachinePreviewReads: () => () => {} }));
vi.mock('@renderer/features/apps/app-file-watches-elsewhere', () => ({ answerAppFileWatches: () => () => {} }));

function fromHost<T>(channel: EventDefinition<T>, data: T) {
  const deliver = host.subscriptions.get(channel.name);
  if (!deliver) throw new Error(`missing subscription for ${channel.name}`);
  deliver(data);
}

const browserRequest = { requestId: 'request-1', projectId: 'project', sessionId: 'session', url: 'https://example.test', intent: 'pinned' } satisfies NonNullable<typeof sessionOpenBrowserInPaneChannel._data>;

let root: Root | undefined;
let container: HTMLDivElement;

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.clearAllMocks();
  host.subscriptions.clear();
  host.openLink.mockReset().mockReturnValue(null);
  host.openBrowser.mockReset();
  host.dispatch.mockReset();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root?.render(<AppMenuEvents />); });
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  container.remove();
  vi.unstubAllGlobals();
});

describe('application menu event bindings', () => {
  it('resolves a native close once in its own window and respects independent bindings', () => {
    expect(host.emit).toHaveBeenCalledWith(menuCloseHandlerChannel.name, true, undefined);
    const child = document.body.appendChild(document.createElement('iframe'));
    const doc = child.contentDocument!;
    child.contentWindow!.name = 'tool';
    const remove = setAuxLayer(doc, doc.body, doc.body);
    try {
      fromHost(menuCloseChannel, { tabFirst: true });
      fromHost(menuCloseChannel, { tabFirst: true, frameName: 'tool' });
      fromHost(menuCloseChannel, { tabFirst: false });
      fromHost(menuCloseChannel, { tabFirst: true, frameName: 'gone' });
      expect(host.dispatch.mock.calls).toEqual([
        [['session.tabClose', 'app.closeWindow'], undefined, document],
        [['session.tabClose', 'app.closeWindow'], undefined, doc],
        ['app.closeWindow', undefined, document],
      ]);
    } finally {
      remove();
      child.remove();
    }

    act(() => root?.unmount());
    root = undefined;
    expect(host.subscriptions.has(menuCloseChannel.name)).toBe(false);
    expect(host.emit).toHaveBeenCalledWith(menuCloseHandlerChannel.name, false, undefined);
  });

  it('acknowledges a pinned browser tab with its pane inventory and cancels only pending acquisitions', () => {
    const opened = vi.fn();
    const pending = vi.fn();
    host.openBrowser.mockReturnValueOnce(opened).mockReturnValueOnce(pending);
    const acquire = { createIfMissing: true, deadline: 10_000 };

    fromHost(sessionOpenBrowserInPaneChannel, { ...browserRequest, acquire });
    const request = host.openBrowser.mock.calls[0]?.[0];
    expect(request?.intent).toBe('newTab');
    request?.onResult({ success: true, browserId: 'browser-1', created: true });
    expect(host.emit).toHaveBeenCalledWith(sessionOpenBrowserInPaneResultChannel.name, {
      requestId: 'request-1', success: true, browserId: 'browser-1', created: true, tabs: [],
    }, undefined);
    fromHost(sessionCancelBrowserAcquireChannel, { requestId: 'request-1' });
    expect(opened).not.toHaveBeenCalled();

    fromHost(sessionOpenBrowserInPaneChannel, { ...browserRequest, requestId: 'request-2', intent: 'preview', acquire });
    expect(host.openBrowser.mock.calls[1]?.[0].intent).toBe('navigate');
    fromHost(sessionCancelBrowserAcquireChannel, { requestId: 'request-2' });
    fromHost(sessionCancelBrowserAcquireChannel, { requestId: 'request-2' });
    expect(pending).toHaveBeenCalledTimes(1);
  });

  it('reports a handled group link failure without opening a browser tab', async () => {
    host.openLink.mockReturnValue(Promise.resolve(false));
    await act(async () => { fromHost(sessionOpenBrowserInPaneChannel, browserRequest); });
    expect(host.openBrowser).not.toHaveBeenCalled();
    expect(host.emit).toHaveBeenCalledWith(sessionOpenBrowserInPaneResultChannel.name, {
      requestId: 'request-1', success: false, error: GROUP_FILE_NOT_OPENED,
    }, undefined);
  });
});
