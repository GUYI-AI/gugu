import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('./app-tab-toolbar', () => ({ AppTabToolbar: () => null }));
vi.mock('@/components/appSlot/ClaimedPage', () => ({ ClaimedPage: () => null }));
vi.mock('@/components/appSlot/AppPeekSlot', () => ({ AppPeekSlot: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('@/lib/sessionConversation', () => ({ useSessionConversation: () => 'private-chat', useAgentFolderChat: () => null, usePrivateChatFolderChat: () => null }));

const { appViewStore, residentPageKey, residentPlace } = await import('./app-view-store');
const { AppAgentStage, stageAppTab, unstageAppTab } = await import('./app-agent-stage');

const tab = { tabKind: 'chime.main', slot: 't', sessionId: 's' };
const page = residentPageKey(tab.tabKind, residentPlace({ sessionId: 's', tabId: 't' }));
const claimedBy = () => appViewStore.claims.get(page)?.element;

describe('an App tab an agent works while another one is in front', () => {
  let root: Root, dom: JSDOM;
  beforeEach(() => {
    dom = new JSDOM('<div id="root"></div>');
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    root = createRoot(dom.window.document.getElementById('root')!);
    act(() => root.render(<AppAgentStage />));
  });
  afterEach(() => {
    act(() => { unstageAppTab(tab); root.unmount(); appViewStore.forgetOpened(tab.tabKind); });
    vi.unstubAllGlobals();
  });
  const stage = () => dom.window.document.querySelector('[data-agent-stage]');

  it('draws the tab’s own page on the stage, gives it to the tab once that shows, and lets go when handed back', () => {
    act(() => stageAppTab(tab));
    expect(claimedBy()?.closest('[data-agent-stage]')).toBe(stage());
    const front = dom.window.document.createElement('div');
    let token = 0;
    act(() => { token = appViewStore.claim(tab.tabKind, { sessionId: 's', tabId: 't', element: front }); });
    expect(claimedBy()).toBe(front);
    act(() => unstageAppTab(tab));
    expect(stage()).toBeNull();
    expect(claimedBy()).toBe(front);
    act(() => appViewStore.release(tab.tabKind, token));
  });

  it('leaves a tab its person sees where it is', () => {
    const front = dom.window.document.createElement('div');
    let token = 0;
    act(() => { token = appViewStore.claim(tab.tabKind, { sessionId: 's', tabId: 't', element: front }); stageAppTab(tab); });
    expect(stage()).toBeNull();
    act(() => appViewStore.release(tab.tabKind, token));
  });

  it('gives a tab opened at a phone’s width a page of that width', () => {
    const phone = { ...tab, slot: 'p', phone: true };
    act(() => stageAppTab(phone));
    expect((stage() as HTMLElement).style.width).toBe('412px');
    expect(appViewStore.claims.get(residentPageKey(tab.tabKind, residentPlace({ sessionId: 's', tabId: 'p' })))?.element.closest('[data-agent-stage]')).toBe(stage());
    act(() => unstageAppTab(phone));
  });

  it('draws a file tab on the stage as the resident page its tab claims', () => {
    const file = { ...tab, slot: 'f', filePath: 'notes.md' };
    act(() => stageAppTab(file));
    const filePage = residentPageKey(tab.tabKind, residentPlace({ sessionId: 's', tabId: 'f', filePath: 'notes.md' }));
    expect(appViewStore.claims.get(filePage)?.filePath).toBe('notes.md');
    expect(appViewStore.claims.get(filePage)?.element.closest('[data-agent-stage]')).toBe(stage());
    act(() => unstageAppTab(file));
  });
});
