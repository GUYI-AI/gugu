// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TabHost } from '@renderer/features/tabs/core/tab-host';
import type { ResolvedTab, TabViewContext } from '@renderer/features/tabs/core/tab-provider';
import { placeIn } from '@renderer/lib/layout/place-in';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@renderer/lib/ipc', () => ({ rpc: { extensions: {
  activate: vi.fn(async () => ({ success: true, data: { partition: 'persist:workspace', entryUrl: 'gugu-ext://workspace/index.html' } })),
  bindSurface: vi.fn(async () => ({ success: true })),
  retargetSurface: vi.fn(async () => ({ success: true })),
  reportLayout: vi.fn(async () => undefined),
} } }));
vi.mock('./installed-apps', () => ({ peekInstalledAppsTracked: () => ({ allTabContributions: [{ kind: 'workspace.file' }], sideWidth: () => undefined, tabTitle: () => 'Files' }) }));
vi.mock('@/lib/sessionConversation', () => ({ useSessionConversation: () => 'private-chat', useAgentFolderChat: () => null }));
vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: (key: string) => key }) }));
vi.mock('./app-tab-toolbar', () => ({ AppTabToolbar: () => null }));
vi.mock('@/components/appSlot/AppPeekSlot', () => ({ AppPeekSlot: ({ children }: { children: ReactNode }) => children }));
vi.mock('./app-mark', () => ({ TabKindMark: () => null }));
vi.mock('./app-file-mark', () => ({ AppFileMark: () => null }));
vi.mock('./app-tab-badge', () => ({ AppTabBadge: () => null }));
const tabItem = vi.hoisted(() => vi.fn((_props: { tooltip?: string }) => null));
vi.mock('@renderer/features/tabs/tab-bar/generic-tab-item', () => ({ GenericTabDragPreview: () => null, GenericTabItem: tabItem }));
vi.mock('./app-commands', () => ({ declaredMenuCommands: () => [], runAppCommand: vi.fn() }));
vi.mock('./app-page-unsaved', () => ({ confirmCloseOfUnsaved: vi.fn(), reloadAppPage: vi.fn() }));
vi.mock('@/lib/guguLinks', () => ({ followLink: vi.fn() }));

const { createAppTabProvider, AppTabResource } = await import('./app-tab-provider');
const { appViewStore, residentPageKey, residentPlace } = await import('./app-view-store');
const { appSurfaceStore } = await import('./app-surface-store');

const provider = createAppTabProvider('workspace', 'file');
const ctx: TabViewContext = { viewId: 'task', place: { kind: 'session', sessionId: 'task', projectId: 'project' } };
const page = residentPageKey(provider.kind, residentPlace({ sessionId: 'task', tabId: 'notes', filePath: 'notes.md' }));

function tabHost(): TabHost {
  return {
    resolvedTabs: [{ tabId: 'notes', kind: provider.kind, isActive: true, resource: new AppTabResource('workspace', 'notes.md') }],
    ctx,
    navigationOf: () => null,
  } as unknown as TabHost;
}

let root: Root;
let block: HTMLElement, park: HTMLElement, sessionPage: HTMLElement;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  block = document.body.appendChild(document.createElement('div'));
  park = document.body.appendChild(document.createElement('div'));
  // A retained session page renders once into its own host, which the screen moves between a block and the park.
  sessionPage = block.appendChild(document.createElement('div'));
  root = createRoot(sessionPage);
});

afterEach(() => {
  act(() => root.unmount());
  appViewStore.forgetOpened(provider.kind);
  block.remove();
  park.remove();
  vi.unstubAllGlobals();
});

it("keeps a file opened with an App out of the session page, so showing another conversation never moves its webview", async () => {
  const Content = provider.TabContent;
  act(() => root.render(<Content host={tabHost()} ctx={ctx} />));
  await settle();
  // The page is the resident layer's, claimed by this slot; nothing that reloads when moved is inside the session page.
  expect(sessionPage.querySelector('webview')).toBeNull();
  const claimed = appViewStore.claims.get(page);
  expect(claimed?.filePath).toBe('notes.md');
  expect(sessionPage.contains(claimed!.element)).toBe(true);
  // Another conversation shown, then this one again: the session page's host goes to the park and back.
  placeIn(sessionPage, park);
  placeIn(sessionPage, block);
  await settle();
  expect(sessionPage.querySelector('webview')).toBeNull();
  expect(appViewStore.claims.get(page)?.element).toBe(claimed!.element);
});

it('lets the page go when its tab is closed', async () => {
  const Content = provider.TabContent;
  act(() => root.render(<Content host={tabHost()} ctx={ctx} />));
  await settle();
  // Bound, as the resident layer binds it: a page nobody looks at stays resident (switching back does not rebuild it).
  appViewStore.setSurface(appViewStore.claims.get(page)!.token, 7);
  act(() => root.render(null));
  expect(appViewStore.residentPages.has(page)).toBe(true);
  provider.closed?.('notes', ctx, [{ filePath: 'notes.md' }]);
  expect(appViewStore.residentPages.has(page)).toBe(false);
});

it("titles a file tab from what its resident page says", () => {
  appSurfaceStore.sayOfPage(page, { error: 'The file could not be read' });
  const Item = provider.TabBarItem;
  const { resolvedTabs: [tab] } = tabHost();
  act(() => root.render(<Item tab={tab as ResolvedTab<InstanceType<typeof AppTabResource>>} host={tabHost()} ctx={ctx} />));
  expect(tabItem.mock.lastCall?.[0].tooltip).toBe('The file could not be read');
  appSurfaceStore.forgetShared(page);
});

it("keeps one page per working copy for a peek's file outside a session, and lets an idle one go past the limit", () => {
  const peek = (workspace: string, tabId = 'peek:x') => residentPageKey(provider.kind, residentPlace({ tabId, workspace, filePath: 'README.md' }));
  expect(peek('folder:dev-a/w1')).not.toBe(peek('folder:dev-b/w1'));
  // A peek closed: its page is idle, and the oldest idle pages of an App beyond three go.
  const open = (workspace: string, tabId: string) => {
    const token = appViewStore.claim(provider.kind, { tabId, workspace, filePath: 'README.md', element: document.createElement('div') });
    appViewStore.setSurface(token, 7);
    appViewStore.release(provider.kind, token);
  };
  open('folder:dev-a/w1', 'peek:1');
  expect(appViewStore.residentPages.has(peek('folder:dev-a/w1', 'peek:1'))).toBe(true);
  for (const tabId of ['peek:2', 'peek:3', 'peek:4']) open('folder:dev-b/w1', tabId);
  expect(appViewStore.residentPages.has(peek('folder:dev-a/w1', 'peek:1'))).toBe(false);
  expect(appViewStore.residentPages.has(peek('folder:dev-b/w1', 'peek:4'))).toBe(true);
});
