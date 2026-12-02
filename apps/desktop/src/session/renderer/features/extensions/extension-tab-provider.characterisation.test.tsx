// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import type { TabHost } from '@renderer/features/tabs/core/tab-host';
import type { TabViewContext } from '@renderer/features/tabs/core/tab-provider';
import type { ExtensionSharedSlot } from './extension-shared-slot';
import type { ExtensionTabPane } from './extension-tab-pane';

const surfaces = vi.hoisted(() => ({
  shared: vi.fn((_props: ComponentProps<typeof ExtensionSharedSlot>) => null),
  file: vi.fn((_props: ComponentProps<typeof ExtensionTabPane>) => null),
}));
vi.mock('./extension-shared-slot', () => ({ ExtensionSharedSlot: surfaces.shared }));
vi.mock('./extension-tab-pane', () => ({ ExtensionTabPane: surfaces.file }));
vi.mock('./installed-extensions', () => ({
  peekInstalledAppsTracked: () => ({
    allTabContributions: [{ kind: 'test.app.main', perSession: true }],
    sideWidth: () => 384,
  }),
}));
vi.mock('./extension-mark', () => ({ TabKindMark: () => null }));
vi.mock('./app-file-mark', () => ({ AppFileMark: () => null }));
vi.mock('./extension-tab-badge', () => ({ ExtensionTabBadge: () => null }));
vi.mock('@renderer/features/tabs/tab-bar/generic-tab-item', () => ({
  GenericTabDragPreview: () => null,
  GenericTabItem: () => null,
}));
vi.mock('@renderer/features/tabs/pane-context', async () => {
  const { createContext } = await import('react');
  return { PaneContext: createContext(null) };
});
vi.mock('./extension-commands', () => ({ declaredMenuCommands: () => [], runExtensionCommand: vi.fn() }));
vi.mock('./app-page-unsaved', () => ({ confirmCloseOfUnsaved: vi.fn(), reloadAppPage: vi.fn() }));
vi.mock('@/lib/guguLinks', () => ({ followLink: vi.fn() }));

const { createExtensionTabProvider, ExtensionTabResource } = await import('./extension-tab-provider');
const provider = createExtensionTabProvider('test.app', 'main');
const ctx: TabViewContext = { viewId: 'thread', place: { kind: 'chat', chatId: 'thread' } };

function renderContent(resource: InstanceType<typeof ExtensionTabResource>, place: TabViewContext, isActive = true) {
  const viewState = { scroll: 42 };
  const host: TabHost = {
    resolvedTabs: [
      { tabId: 'chat', kind: 'conversation', isActive: true, resource: { dispose: vi.fn() } },
      { tabId: 'extension', kind: provider.kind, isActive, resource },
    ],
    ctx: place,
    resolvedActiveTabId: 'chat',
    navigationOf: () => ({ index: 0, pages: [{ kind: provider.kind, state: {}, viewState }, { kind: 'conversation', state: {} }] }),
    goTo: vi.fn(async () => false),
    canGo: vi.fn(() => false),
    go: vi.fn(async () => false),
    setPageViewState: vi.fn(),
    openKind: vi.fn(),
    setActiveTab: vi.fn(),
    closeTab: vi.fn(),
    requestCloseTab: vi.fn(),
    closeOthers: vi.fn(),
    closeToRight: vi.fn(),
    closeAll: vi.fn(),
    tabFill: () => null,
    splitTab: vi.fn(),
    separatePair: vi.fn(),
    inSplitLayout: false,
    tabSplitBlocked: () => null,
    tabWindowOpener: () => null,
    signalActivateIntent: vi.fn(),
    renameRequest: null,
    requestRename: vi.fn(),
    clearRenameRequest: vi.fn(),
    commitRename: vi.fn(),
  };
  const Content = provider.TabContent;
  renderToStaticMarkup(<Content host={host} ctx={place} />);
}

beforeEach(() => vi.clearAllMocks());

it('uses the manifest width and lifetime for app pages, and keeps host-opened files distinct', () => {
  expect(provider.resourceKey({})).toBe('app');
  expect(provider.onBeforeOpen?.({}, ctx)).toEqual({ perSession: true });
  expect(provider.sideWidth?.({})).toBe(384);
  const file = { filePath: 'docs/index.md', byHost: true } as const;
  expect(provider.onBeforeOpen?.(file, ctx)).toEqual(file);
  expect(provider.resourceKey(file)).not.toBe(provider.resourceKey({ filePath: file.filePath }));
  expect(provider.sideWidth?.(file)).toBeUndefined();
});

it('shows the active app beside the focused conversation with its own history', () => {
  renderContent(new ExtensionTabResource('test.app'), ctx);
  expect(surfaces.shared.mock.lastCall?.[0]).toMatchObject({
    tabKind: provider.kind,
    tabId: 'extension',
    chatId: 'thread',
    sessionId: undefined,
    perSession: true,
    viewState: { scroll: 42 },
    navigation: { canBack: false, canForward: true, backToConversation: false },
  });
  expect(surfaces.file).not.toHaveBeenCalled();
});

it('sends a host-opened file to the task pane with its stored view state', () => {
  renderContent(new ExtensionTabResource('test.app', 'docs/index.md', undefined, undefined, true), {
    viewId: 'task',
    place: { kind: 'session', sessionId: 'task', projectId: 'project' },
  });
  expect(surfaces.file.mock.lastCall?.[0]).toMatchObject({
    extensionId: 'test.app',
    tabId: 'extension',
    sessionId: 'task',
    filePath: 'docs/index.md',
    byHost: true,
    viewState: { scroll: 42 },
  });
  expect(surfaces.shared).not.toHaveBeenCalled();
});

it('keeps an inactive or differently owned resource out of this pane', () => {
  renderContent(new ExtensionTabResource('test.app'), ctx, false);
  renderContent(new ExtensionTabResource('other.app'), ctx);
  expect(surfaces.shared).not.toHaveBeenCalled();
  expect(surfaces.file).not.toHaveBeenCalled();
});
