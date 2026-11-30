// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatItem } from '@gugu/core/shared/types/chat';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/**
 * Opening a file never moves the person out of the conversation they asked it in (gugu-dev#1855). A topic shares its
 * source group's folder: a file of that folder asked for from the topic — by a message, or by an App page drawn in the
 * topic (`gugu.openLink`, a Markdown image) — shows in the topic. Only an open asked nowhere (a banner, a URL from the OS)
 * brings the file's own chat up.
 */
const GROUP = '10000000-0000-4000-8000-000000000001';
const TOPIC = '20000000-0000-4000-8000-000000000002';
const OTHER = '30000000-0000-4000-8000-000000000003';
const ITEM = '40000000-0000-4000-8000-000000000004';
const state = vi.hoisted(() => ({ fileChat: '' }));
vi.mock('@/components/appSlot/appsHere', () => ({
  appsHere: {
    groupFileOpener: async ({ itemId }: { itemId: string }) => ({
      success: true,
      data: { chatId: state.fileChat, itemId, name: 'gradient.png', typedName: 'gradient.png', file: { contentType: 'image/png', version: 1 }, choice: { kind: 'none' } },
    }),
  },
}));

const { useLinkNavigation } = await import('@/hooks/useLinkNavigation');
const { chatShowingFile, openLinkTarget, OPEN_LINK_TARGET } = await import('@/lib/guguLinks');
const { applyExtensionHostAction } = await import('@renderer/features/extensions/host-action-handlers');

const chats = [
  { id: GROUP, kind: 'group', source_chat_id: null },
  { id: TOPIC, kind: 'topic', source_chat_id: GROUP },
  { id: OTHER, kind: 'group', source_chat_id: null },
] as unknown as ChatItem[];
const folderOf = (id: string) => { const row = chats.find((chat) => chat.id === id); return row ? (row.kind === 'topic' ? row.source_chat_id ?? null : row.id) : null; };

describe('chatShowingFile', () => {
  it('shows a file where it was asked when that chat shows its folder, else in its own chat', () => {
    expect(chatShowingFile(TOPIC, GROUP, folderOf)).toBe(TOPIC);
    expect(chatShowingFile(GROUP, GROUP, folderOf)).toBe(GROUP);
    // Another chat's file (a forwarded one), or asked nowhere: its own chat comes up.
    expect(chatShowingFile(OTHER, GROUP, folderOf)).toBe(GROUP);
    expect(chatShowingFile(undefined, GROUP, folderOf)).toBe(GROUP);
  });
});

describe('a file opened from a topic', () => {
  let root: Root;
  const opened = vi.fn();
  beforeEach(async () => {
    state.fileChat = GROUP;
    opened.mockReset();
    function Shell() {
      useLinkNavigation({
        ownerId: 'owner', chats: () => chats, contacts: () => [],
        openChat: vi.fn(), openFile: (chatId) => { opened(chatId); }, openApp: vi.fn(), openProject: vi.fn(), openOwnApp: vi.fn(), openAssistant: vi.fn(),
      });
      return null;
    }
    root = createRoot(document.createElement('div'));
    await act(async () => { root.render(<Shell />); });
  });
  afterEach(() => act(() => root.unmount()));

  it('stays in the topic when an App page drawn there asks (its origin names the topic)', async () => {
    await act(async () => {
      await applyExtensionHostAction({ origin: { pageId: null, extensionId: 'workspace', sessionId: null, tabId: 'widget:md', chatId: TOPIC }, action: { kind: 'openLinkTarget', target: { kind: 'file', itemId: ITEM } } });
    });
    expect(opened).toHaveBeenCalledWith(TOPIC);
  });

  it('stays in the topic when a message there asks', async () => {
    await act(async () => { await openLinkTarget({ kind: 'file', itemId: ITEM }, { message: { id: 'm', chat_id: TOPIC } as never, fileName: 'gradient.png' }); });
    expect(opened).toHaveBeenCalledWith(TOPIC);
  });

  it("brings the file's own chat up when the open was asked nowhere (a banner, the OS)", async () => {
    await act(async () => { await applyExtensionHostAction({ origin: null, action: { kind: 'openLinkTarget', target: { kind: 'file', itemId: ITEM } } }); });
    expect(opened).toHaveBeenCalledWith(GROUP);
  });

  it("brings another chat's file up in that chat", async () => {
    state.fileChat = OTHER;
    await act(async () => { await openLinkTarget({ kind: 'file', itemId: ITEM }, { from: { chatId: TOPIC } }); });
    expect(opened).toHaveBeenCalledWith(OTHER);
  });
});

describe("the phone's App page link", () => {
  it("is handed to the window as the page's own action, so it opens where the page is", async () => {
    const { openPhoneLink } = await import('@/components/appSlot/phoneAppHost');
    const asker = vi.fn(async () => undefined);
    const seen = vi.fn();
    // The window's shell, had the link come to it without the page: it answers, so a regression fails here, not by timing out.
    const listener = (event: Event) => { seen(); event.preventDefault(); (event as CustomEvent<{ resolve(): void }>).detail.resolve(); };
    window.addEventListener(OPEN_LINK_TARGET, listener);
    try {
      await openPhoneLink(`gugu-file://${ITEM}`, undefined, asker);
    } finally { window.removeEventListener(OPEN_LINK_TARGET, listener); }
    expect(asker).toHaveBeenCalledWith({ kind: 'openLinkTarget', target: { kind: 'file', itemId: ITEM } });
    expect(seen).not.toHaveBeenCalled();
  });
});
