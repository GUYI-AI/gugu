import { afterEach, expect, it, vi } from 'vitest';
import { createTabProvider, createTabRegistry } from '@renderer/features/tabs/core/tab-provider-registry';
import { PaneLayoutStore } from '@renderer/features/tabs/pane-layout-store';
import { closeSessionPaneTab, sessionPaneTabs } from './session-pane-tabs';

vi.mock('@renderer/features/browser/browser-session-store', () => ({ browserSessionStore: {} }));
vi.mock('@renderer/lib/ipc', () => ({ rpc: {} }));

let layout: PaneLayoutStore;
afterEach(() => layout.dispose());

// The wide view keeps a pane's last tab until the pane has moved off the screen. An agent was told its person kept it.
it('answers that a pane’s last tab closed while the pane still moves away', async () => {
  const provider = (kind: string) => createTabProvider({
    kind, resourceKey: () => kind, initialize: () => ({ dispose() {} }), dispose() {},
    TabBarItem: () => null, TabBarItemDragPreview: () => null, TabContent: () => null,
  });
  layout = new PaneLayoutStore(createTabRegistry(['acp-chat', 'file'].map(provider)), { viewId: 'close' }, undefined, {
    placementMemory: { read: () => undefined, write() {} },
  });
  layout.setDimensions(1400, 800);
  const chat = layout.open('acp-chat', {}, { from: null, intent: 'newTab' })!;
  const file = layout.open('file', {}, { from: null, intent: 'newTab' })!;
  layout.pairWith(chat, file, { edge: 'right', focus: true });
  layout.attachMotion();

  const result = await closeSessionPaneTab(layout, file);

  expect(layout.closingPaneId).toBeDefined();
  expect(result.closed).toBe(true);
  expect(result.tabs.map((tab) => tab.tab_id)).toEqual([chat]);
  expect(sessionPaneTabs(layout)).toHaveLength(1);
});
