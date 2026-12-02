import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SurfaceShownContext } from '@/lib/retainedSurface';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const store = vi.hoisted(() => ({ claim: vi.fn(() => 'token'), release: vi.fn() }));
vi.mock('./extension-view-store', () => ({ appViewStore: store }));
vi.mock('./extension-tab-toolbar', () => ({ AppTabToolbar: () => null }));
vi.mock('@/lib/sessionConversation', () => ({
  useSessionConversation: (id: string | null) => id ? 'private-chat' : null,
  useSessionProjectChat: (id: string | null) => id ? 'project-group' : null,
}));

const { AppSharedSlot: ExtensionSharedSlot } = await import('./extension-shared-slot');

let root: Root;
const slot = (shown: boolean) => (
  <SurfaceShownContext.Provider value={shown}>
    <ExtensionSharedSlot tabKind="omnisearch.settings" sessionId="s" tabId="t" />
  </SurfaceShownContext.Provider>
);

describe('ExtensionSharedSlot: the App page goes where the page on screen asks', () => {
  beforeEach(() => {
    store.claim.mockClear();
    store.release.mockClear();
    const dom = new JSDOM('<div id="root"></div>');
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    // The App page sits on a track cut, which measures its row and waits for its first frame.
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('requestAnimationFrame', () => 0);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    root = createRoot(dom.window.document.getElementById('root')!);
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  it('a hidden retained page holds no claim; shown it claims once, hidden again it releases', () => {
    act(() => root.render(slot(false)));
    expect(store.claim).toHaveBeenCalledTimes(0);
    act(() => root.render(slot(true)));
    expect(store.claim).toHaveBeenCalledTimes(1);
    act(() => root.render(slot(false)));
    expect(store.release).toHaveBeenCalledTimes(1);
  });

  it('only Files binds its task chat-file root to the project group', () => {
    act(() => root.render(<ExtensionSharedSlot tabKind="workspace.main" sessionId="s" tabId="t" />));
    expect(store.claim).toHaveBeenLastCalledWith('workspace.main', expect.objectContaining({ conversation: 'private-chat', resourceChat: 'project-group' }));
    act(() => root.render(<ExtensionSharedSlot tabKind="omnisearch.settings" sessionId="s" tabId="t" />));
    expect(store.claim).toHaveBeenLastCalledWith('omnisearch.settings', expect.objectContaining({ conversation: 'private-chat' }));
    expect(store.claim).toHaveBeenLastCalledWith('omnisearch.settings', expect.not.objectContaining({ resourceChat: 'project-group' }));
  });

  it('keeps a file slot in its explicit chat without inheriting the task conversation or project group', () => {
    const viewState = { folder: 'inbox' };
    const navigation = { canBack: false, canForward: true };
    act(() => root.render(
      <ExtensionSharedSlot tabKind="workspace.main" sessionId="s" chatId="chat" itemId="file"
        tabId="t" perSession viewState={viewState} navigation={navigation} />,
    ));
    expect(store.claim).toHaveBeenLastCalledWith('workspace.main', expect.objectContaining({
      sessionId: 's', chatId: 'chat', itemId: 'file', tabId: 't', perSession: true, viewState, navigation,
    }));
    expect(store.claim).toHaveBeenLastCalledWith('workspace.main', expect.not.objectContaining({ conversation: 'private-chat' }));
    expect(store.claim).toHaveBeenLastCalledWith('workspace.main', expect.not.objectContaining({ resourceChat: 'project-group' }));
  });

  it('releases and claims again only when the navigation flags change', () => {
    const render = (canBack: boolean) => act(() => root.render(
      <ExtensionSharedSlot tabKind="omnisearch.settings" sessionId="s" tabId="t" navigation={{ canBack, canForward: false }} />,
    ));
    render(false);
    render(false);
    expect(store.claim).toHaveBeenCalledTimes(1);
    expect(store.release).not.toHaveBeenCalled();

    render(true);
    expect(store.release).toHaveBeenCalledExactlyOnceWith('omnisearch.settings', 'token');
    expect(store.claim).toHaveBeenCalledTimes(2);
    expect(store.claim).toHaveBeenLastCalledWith('omnisearch.settings',
      expect.objectContaining({ navigation: { canBack: true, canForward: false } }));
  });
});
