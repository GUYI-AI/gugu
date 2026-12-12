import { afterEach, describe, expect, it } from 'vitest';
import { createTabProvider, createTabRegistry } from './core/tab-provider-registry';
import { PaneLayoutStore } from './pane-layout-store';

// A new tab opens on a start page (the blank browser page: «where to?»). What it opens takes its place in that tab, and
// the tab's history does not keep the start page: Back had led to an empty page nobody came from.

const layouts: PaneLayoutStore[] = [];
afterEach(() => layouts.splice(0).forEach((layout) => layout.dispose()));

function make() {
  const provider = (kind: string) => createTabProvider({
    kind,
    resourceKey: (state: { path?: string; url?: string }) => state?.path ?? kind,
    ...(kind === 'browser' && { startPage: (state: { path?: string; url?: string }) => state.url === undefined }),
    initialize: () => ({ dispose() {} }),
    dispose() {},
    TabBarItem: () => null,
    TabBarItemDragPreview: () => null,
    TabContent: () => null,
  });
  const layout = new PaneLayoutStore(createTabRegistry(['browser', 'app', 'file'].map(provider)), { viewId: 'start-page-history' }, undefined, {
    placementMemory: { read: () => undefined, write() {} },
  });
  layout.setDimensions(1200, 800);
  layouts.push(layout);
  return layout;
}

const historyOf = (layout: PaneLayoutStore, tabId: string) => {
  const history = layout.groups.map(({ pane }) => pane.navigationOf(tabId)).find(Boolean)!;
  return { kinds: history.pages.map((page) => page.kind), index: history.index };
};

describe('a page opened from a start page takes its place', () => {
  it('leaves the tab with that one page: nothing to go back to', () => {
    const layout = make();
    const tab = layout.open('browser', {}, { from: null, intent: 'newTab' })!;
    layout.open('app', { path: 'kanban' }, { from: tab, intent: 'navigate', inPlace: true });
    expect(historyOf(layout, tab)).toEqual({ kinds: ['app'], index: 0 });
  });

  it('keeps the pages before the start page', () => {
    const layout = make();
    const tab = layout.open('file', { path: 'a.md' }, { from: null, intent: 'newTab' })!;
    layout.open('browser', {}, { from: tab, intent: 'navigate', inPlace: true });
    layout.open('app', { path: 'kanban' }, { from: tab, intent: 'navigate', inPlace: true });
    expect(historyOf(layout, tab)).toEqual({ kinds: ['file', 'app'], index: 1 });
  });

  it('a page that is somewhere (a web page, a file) stays in the history of what it opens', () => {
    const layout = make();
    const tab = layout.open('browser', { url: 'https://example.com', path: 'web' }, { from: null, intent: 'newTab' })!;
    layout.open('app', { path: 'kanban' }, { from: tab, intent: 'navigate', inPlace: true });
    expect(historyOf(layout, tab)).toEqual({ kinds: ['browser', 'app'], index: 1 });
    layout.open('file', { path: 'a.md' }, { from: tab, intent: 'navigate', inPlace: true });
    expect(historyOf(layout, tab)).toEqual({ kinds: ['browser', 'app', 'file'], index: 2 });
  });
});
