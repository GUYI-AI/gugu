// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatItem } from '@gugu/core/shared/types/chat';
import { installIdentityDirectoryBridge, publishIdentityDirectory } from '@/lib/identityDirectoryBridge';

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
const AGENT_DM = '90000000-0000-4000-8000-000000000009';
const PERSON_DM = 'a0000000-0000-4000-8000-00000000000a';
const ITEM = '40000000-0000-4000-8000-000000000004';
const state = vi.hoisted(() => ({
  fileChat: '',
  fileLookup: vi.fn(),
  fileLookupPending: null as Promise<void> | null,
  fileLookupFails: null as Error | null,
  fileLookupAnswer: null as unknown,
  metadata: new Map<string, unknown>(),
}));
vi.mock('@/lib/fileMetadataReplica', () => ({ chatFileMetadata: { peekValue: (itemId: string) => state.metadata.get(itemId) } }));
vi.mock('@/components/appSlot/appsHere', () => ({
  appsHere: {
    groupFileOpener: async (request: { itemId: string }) => {
      state.fileLookup(request);
      if (state.fileLookupPending) await state.fileLookupPending;
      if (state.fileLookupFails) throw state.fileLookupFails;
      if (state.fileLookupAnswer) return state.fileLookupAnswer;
      return {
        success: true,
        data: { chatId: state.fileChat, itemId: request.itemId, name: 'gradient.png', typedName: 'gradient.png', file: { contentType: 'image/png' }, choice: { kind: 'none' } },
      };
    },
  },
}));

// The agent talking in the private chat 9000… was born in group 1000… (`agentFolderChat`).
vi.mock('@/lib/sessionConversation', () => ({
  privateChatFolderChat: (id: string) => (id === '90000000-0000-4000-8000-000000000009' ? '10000000-0000-4000-8000-000000000001' : null),
}));

const { readableTopic } = await import('@/lib/readableTopic');
const { useLinkNavigation } = await import('@/hooks/useLinkNavigation');
const { chatShowingFile, folderChatOf, openLinkTarget, openWithPlace, OPEN_LINK_TARGET, OpenOffline, OpenSuperseded } = await import('@/lib/guguLinks');
const { link } = await import('@/lib/connection/link');
const { APP_OPEN_WITH_EVENT } = await import('@/session/shared/extensions/app-runtime-protocol');
const { applyAppHostAction } = await import('@renderer/features/apps/host-action-handlers');

const chats = [
  { id: GROUP, kind: 'group', source_chat_id: null },
  { id: TOPIC, kind: 'topic', source_chat_id: GROUP },
  { id: OTHER, kind: 'group', source_chat_id: null },
  { id: AGENT_DM, kind: 'dm', source_chat_id: null },
  { id: PERSON_DM, kind: 'dm', source_chat_id: null },
] as unknown as ChatItem[];
// The agent talking in AGENT_DM was born in GROUP (`agentFolderChat`); nobody's agent talks in PERSON_DM.
const privateChatFolder = (id: string) => (id === AGENT_DM ? GROUP : null);
const folderOf = (id: string) => folderChatOf(chats.find((chat) => chat.id === id), privateChatFolder);

describe('folderChatOf', () => {
  it('answers which folder a conversation shows: a group its own, a topic its source, an agent chat its agent folder', () => {
    expect(folderOf(GROUP)).toBe(GROUP);
    expect(folderOf(TOPIC)).toBe(GROUP);
    expect(folderOf(AGENT_DM)).toBe(GROUP);
    expect(folderOf(PERSON_DM)).toBe(PERSON_DM);
    // Not known here: no answer (looked up, never taken for another group's).
    expect(folderOf('70000000-0000-4000-8000-000000000007')).toBeNull();
  });
});

describe('chatShowingFile', () => {
  it('shows a file where it was asked when that chat shows its folder, else in its own chat', () => {
    expect(chatShowingFile(TOPIC, GROUP, folderOf)).toBe(TOPIC);
    expect(chatShowingFile(GROUP, GROUP, folderOf)).toBe(GROUP);
    // The private chat of an agent born in the group shows the group's folder: the file opens there, no jump.
    expect(chatShowingFile(AGENT_DM, GROUP, folderOf)).toBe(AGENT_DM);
    expect(chatShowingFile(PERSON_DM, GROUP, folderOf)).toBe(GROUP);
    // Another chat's file (a forwarded one), or asked nowhere: its own chat comes up.
    expect(chatShowingFile(OTHER, GROUP, folderOf)).toBe(GROUP);
    expect(chatShowingFile(undefined, GROUP, folderOf)).toBe(GROUP);
  });
});

describe("a page's files.openWith answer", () => {
  it('shows in the chat the page is drawn in when that chat shows the folder, with the asking tab', () => {
    expect(openWithPlace({ askedIn: TOPIC, chatId: GROUP, from: 'tab-1' }, folderOf)).toEqual({ chatId: TOPIC, from: 'tab-1' });
    // Another chat's file: that chat comes up, and the asking tab (a tab of the topic) does not go with it.
    expect(openWithPlace({ askedIn: TOPIC, chatId: OTHER, from: 'tab-1' }, folderOf)).toEqual({ chatId: OTHER });
    // A page in no chat (an App's own page, a session's tab): the file's chat.
    expect(openWithPlace({ chatId: GROUP }, folderOf)).toEqual({ chatId: GROUP });
  });

  it("names the chat of a message's card that asked (no panel tab: its origin's chat)", async () => {
    const seen: unknown[] = [];
    const listener = (event: Event) => { seen.push((event as CustomEvent).detail); };
    window.addEventListener(APP_OPEN_WITH_EVENT, listener);
    try {
      const detail = { chatId: GROUP, itemId: ITEM, name: 'gradient.png', typedName: 'gradient.png', file: { contentType: 'image/png' }, choice: { kind: 'none' } };
      await applyAppHostAction({ origin: { pageId: null, extensionId: 'cards', sessionId: null, tabId: 'widget:w1', chatId: TOPIC }, action: { kind: 'openWith', detail } as never });
    } finally { window.removeEventListener(APP_OPEN_WITH_EVENT, listener); }
    expect(seen).toEqual([expect.objectContaining({ chatId: GROUP, askedIn: TOPIC })]);
    expect(openWithPlace(seen[0] as { askedIn?: string; chatId: string }, folderOf).chatId).toBe(TOPIC);
  });
});

describe('opening links in the chat shell', () => {
  let root: Root;
  const opened = vi.fn();
  const openedSource = vi.fn();
  const openedAs = vi.fn();
  const openChat = vi.fn();
  const readChat = vi.fn<(id: string) => Promise<ChatItem | undefined>>();
  const openSender = vi.fn();
  const openApp = vi.fn();
  const openOwnApp = vi.fn();
  const sender = { id: 'fixture-sender', display_name: 'Fixture sender', avatar: null, bio: null };
  beforeEach(async () => {
    state.fileChat = GROUP;
    state.fileLookupPending = null;
    state.metadata.clear();
    for (const mock of [state.fileLookup, opened, openedSource, openedAs, readChat, openChat, openSender, openApp, openOwnApp]) mock.mockReset();
    installIdentityDirectoryBridge();
    publishIdentityDirectory({ [sender.id]: sender as never }, null);
    function Shell() {
      useLinkNavigation({
        ownerId: 'owner', chats: () => chats, readChat,
        openChat, openSender, openFile: (chatId, _target, request, detail) => { opened(chatId); openedSource(request); openedAs(detail); }, openApp, openOwnApp, openShareRoute: () => {},
      });
      return null;
    }
    root = createRoot(document.createElement('div'));
    await act(async () => { root.render(<Shell />); });
  });
  afterEach(() => { publishIdentityDirectory(null, null); return act(() => root.unmount()); });


  it('opens a readable topic missing from the inbox without waiting for its list row', async () => {
    const id = '50000000-0000-4000-8000-000000000005';
    const lookup = vi.spyOn(readableTopic, 'reread').mockResolvedValue({ ...chats[1]!, id });
    readChat.mockRejectedValue(new Error('list read timed out'));
    try {
      await openLinkTarget({ kind: 'chat', chatId: id });
      expect(lookup).toHaveBeenCalledWith(id);
      expect(readChat).not.toHaveBeenCalled();
      expect(openChat).toHaveBeenCalledWith(id, false);
    } finally { lookup.mockRestore(); }
  });

  it('still opens a joined conversation when the topic lookup fails', async () => {
    const id = '50000000-0000-4000-8000-000000000005';
    const lookup = vi.spyOn(readableTopic, 'reread').mockRejectedValue(new Error('read failed'));
    readChat.mockResolvedValue({ ...chats[0]!, id });
    try {
      await openLinkTarget({ kind: 'chat', chatId: id });
      expect(openChat).toHaveBeenCalledWith(id, false);
    } finally { lookup.mockRestore(); }
  });

  it('keeps a missing reference distinct from a failed identity read', async () => {
    const id = '50000000-0000-4000-8000-000000000005';
    const failure = new Error('read failed');
    const lookup = vi.spyOn(readableTopic, 'reread').mockResolvedValueOnce(null).mockRejectedValueOnce(failure);
    try {
      const open = () => openLinkTarget({ kind: 'chat', chatId: id });
      const missing = await open().catch((error: Error) => error);
      const failed = await open().catch((error: Error) => error);
      expect(missing).toBeInstanceOf(Error);
      expect(failed).toMatchObject({ cause: failure });
      expect((failed as Error).message).not.toBe((missing as Error).message);
      expect(openChat).not.toHaveBeenCalled();
    } finally { lookup.mockRestore(); }
  });

  it('stays in the topic when an App page drawn there asks (its origin names the topic)', async () => {
    await act(async () => {
      await applyAppHostAction({ origin: { pageId: null, extensionId: 'workspace', sessionId: null, tabId: 'widget:md', chatId: TOPIC }, action: { kind: 'openLinkTarget', target: { kind: 'file', itemId: ITEM } } });
    });
    expect(opened).toHaveBeenCalledWith(TOPIC);
  });

  it('stays in the topic when a message there asks', async () => {
    await act(async () => { await openLinkTarget({ kind: 'file', itemId: ITEM }, { message: { id: 'm', chat_id: TOPIC } as never, fileName: 'gradient.png' }); });
    expect(opened).toHaveBeenCalledWith(TOPIC);
  });

  it("stays in the private chat of an agent born in the file's group (it shows that group's folder)", async () => {
    await act(async () => { await openLinkTarget({ kind: 'file', itemId: ITEM }, { message: { id: 'm', chat_id: AGENT_DM } as never, fileName: 'gradient.png' }); });
    expect(opened).toHaveBeenCalledWith(AGENT_DM);
  });

  it('reads a conversation the list does not hold yet before deciding, and opens the file there', async () => {
    const unlisted = '80000000-0000-4000-8000-000000000008';
    const lookup = vi.spyOn(readableTopic, 'reread').mockResolvedValue({ ...chats[1]!, id: unlisted });
    try {
      await act(async () => { await openLinkTarget({ kind: 'file', itemId: ITEM }, { message: { id: 'm', chat_id: unlisted } as never, fileName: 'gradient.png' }); });
      expect(opened).toHaveBeenCalledWith(unlisted);
    } finally { lookup.mockRestore(); }
  });

  it('says it when the conversation it was asked in cannot be read, rather than jumping to the group', async () => {
    const unlisted = '80000000-0000-4000-8000-000000000008';
    const lookup = vi.spyOn(readableTopic, 'reread').mockResolvedValue(null);
    readChat.mockResolvedValue(undefined);
    try {
      const failed = await openLinkTarget({ kind: 'file', itemId: ITEM }, { message: { id: 'm', chat_id: unlisted } as never, fileName: 'gradient.png' }).catch((error: Error) => error);
      expect(failed).toBeInstanceOf(Error);
      expect(opened).not.toHaveBeenCalled();
    } finally { lookup.mockRestore(); }
  });

  it('puts up a waiting page for a link in a message only when the file is known not to be a picture (no flash before the viewer)', async () => {
    const message = { id: 'm', chat_id: GROUP } as never;
    // The pill read it as a picture: the viewer opens over the chat, nothing waits in the panel first.
    state.metadata.set(ITEM, { status: 'ready', revision: { file_name: 'gradient.png', content_type: 'image/png' } });
    await act(async () => { await openLinkTarget({ kind: 'file', itemId: ITEM }, { message }); });
    expect(openedAs.mock.calls[0]?.[0]).not.toHaveProperty('wait');
    // Not read yet: not known to be anything but a picture, so nothing waits either.
    state.metadata.clear();
    openedAs.mockReset();
    await act(async () => { await openLinkTarget({ kind: 'file', itemId: ITEM }, { message }); });
    expect(openedAs.mock.calls[0]?.[0]).not.toHaveProperty('wait');
    // A document: its waiting page, titled with the name its pill read.
    state.metadata.set(ITEM, { status: 'ready', revision: { file_name: 'plan.pdf', content_type: 'application/pdf' } });
    openedAs.mockReset();
    await act(async () => { await openLinkTarget({ kind: 'file', itemId: ITEM }, { message }); });
    expect(openedAs.mock.calls[0]?.[0]).toHaveProperty('wait');
  });

  it("hands a click on an agent's session page to the shell with that page, in the file's own chat, with no chat's waiting tab", async () => {
    const page = { kind: 'session' as const, projectId: 'project', sessionId: 'session' };
    await act(async () => { await openLinkTarget({ kind: 'file', itemId: ITEM }, { from: page }); });
    expect(opened).toHaveBeenCalledWith(GROUP);
    expect(openedSource.mock.calls[0]?.[0]).toMatchObject({ from: page });
    expect(openedAs.mock.calls[0]?.[0]).not.toHaveProperty('wait');
  });

  it("brings the file's own chat up when the open was asked nowhere (a banner, the OS)", async () => {
    await act(async () => { await applyAppHostAction({ origin: null, action: { kind: 'openLinkTarget', target: { kind: 'file', itemId: ITEM } } }); });
    expect(opened).toHaveBeenCalledWith(GROUP);
  });

  it("brings another chat's file up in that chat", async () => {
    state.fileChat = OTHER;
    await act(async () => { await openLinkTarget({ kind: 'file', itemId: ITEM }, { from: { chatId: TOPIC } }); });
    expect(opened).toHaveBeenCalledWith(OTHER);
  });

  it('joins a second click on a pending file and resolves it in the source group', async () => {
    const pending = Promise.withResolvers<void>();
    state.fileLookupPending = pending.promise;
    await act(async () => {
      const target = { kind: 'file' as const, itemId: ITEM };
      const first = openLinkTarget(target, { chatId: TOPIC, from: { chatId: TOPIC, tabId: 'asking-tab' } });
      const second = openLinkTarget(target);
      // Named in the topic: the host reads a topic as its source when it checks the file is there.
      await vi.waitFor(() => expect(state.fileLookup).toHaveBeenCalledWith({ itemId: ITEM, chatId: TOPIC }));
      pending.resolve();
      await Promise.all([first, second]);
    });
    expect(state.fileLookup).toHaveBeenCalledTimes(1);
    expect(opened.mock.calls).toEqual([[TOPIC]]);
  });

  it('opens a file again after a failed chat link superseded the earlier click', async () => {
    const pending = Promise.withResolvers<void>();
    state.fileLookupPending = pending.promise;
    const failure = new Error('Topic read interrupted');
    const lookup = vi.spyOn(readableTopic, 'reread').mockRejectedValueOnce(failure);
    try {
      const target = { kind: 'file' as const, itemId: ITEM };
      const first = expect(openLinkTarget(target)).rejects.toBeInstanceOf(OpenSuperseded);
      await vi.waitFor(() => expect(state.fileLookup).toHaveBeenCalledOnce());
      await expect(openLinkTarget({ kind: 'chat', chatId: '50000000-0000-4000-8000-000000000005' })).rejects.toMatchObject({ cause: failure });
      state.fileLookupPending = null;
      const retry = openLinkTarget(target, { from: { chatId: TOPIC } });
      pending.resolve();
      await Promise.all([first, retry]);
      expect(state.fileLookup).toHaveBeenCalledTimes(2);
      expect(opened.mock.calls).toEqual([[TOPIC]]);
    } finally { lookup.mockRestore(); }
  });

  it('does not open an older file when a chat navigation overtakes its reply', async () => {
    const pending = Promise.withResolvers<void>();
    state.fileLookupPending = pending.promise;
    await act(async () => {
      const first = openLinkTarget({ kind: 'file', itemId: ITEM }, { from: { chatId: TOPIC } });
      const superseded = expect(first).rejects.toBeInstanceOf(OpenSuperseded);
      await vi.waitFor(() => expect(state.fileLookup).toHaveBeenCalledTimes(1));
      await openLinkTarget({ kind: 'chat', chatId: TOPIC });
      pending.resolve();
      await superseded;
    });
    expect(openChat).toHaveBeenCalledWith(TOPIC, false);
    expect(opened).not.toHaveBeenCalled();
  });

  it('says an opener that could not be asked offline as offline, only for the latest request and only while offline', async () => {
    state.fileLookupFails = new TypeError('Failed to fetch');
    try {
      link.os(false);
      const before = state.fileLookup.mock.calls.length;
      await act(async () => { await expect(openLinkTarget({ kind: 'file', itemId: ITEM }, { from: { chatId: TOPIC } })).rejects.toBeInstanceOf(OpenOffline); });
      // The system offline already: the opener is not asked at all.
      expect(state.fileLookup).toHaveBeenCalledTimes(before);
      // A link down on one unanswered request, the system online: still asked (it may answer).
      link.os(true);
      link.socketEnded(false, link.proofs()); // no socket open: an unanswered request then counts (the suite opens one)
      const answer = link.request();
      answer('failed');
      expect(link.state()).toBe('down');
      await act(async () => { await expect(openLinkTarget({ kind: 'file', itemId: ITEM }, { from: { chatId: TOPIC } })).rejects.toBeInstanceOf(OpenOffline); });
      expect(state.fileLookup).toHaveBeenCalledTimes(before + 1);
      // Online when asked, offline when its answer failed: said as offline too.
      link.os(true);
      let pending = Promise.withResolvers<void>();
      state.fileLookupPending = pending.promise;
      await act(async () => {
        const asking = openLinkTarget({ kind: 'file', itemId: ITEM }, { from: { chatId: TOPIC } });
        const offline = expect(asking).rejects.toBeInstanceOf(OpenOffline);
        await vi.waitFor(() => expect(state.fileLookup).toHaveBeenCalledTimes(before + 2));
        link.os(false);
        pending.resolve();
        await offline;
      });
      // Superseded while it waited: its offline answer opens nothing.
      link.os(true);
      pending = Promise.withResolvers<void>();
      state.fileLookupPending = pending.promise;
      await act(async () => {
        const first = openLinkTarget({ kind: 'file', itemId: ITEM }, { from: { chatId: TOPIC } });
        const superseded = expect(first).rejects.toBeInstanceOf(OpenSuperseded);
        await vi.waitFor(() => expect(state.fileLookup).toHaveBeenCalledTimes(before + 3));
        await openLinkTarget({ kind: 'chat', chatId: TOPIC });
        link.os(false);
        pending.resolve();
        await superseded;
      });
      state.fileLookupPending = null;
      // Online, a failed opener is the failure it is.
      link.os(true);
      await act(async () => { await expect(openLinkTarget({ kind: 'file', itemId: ITEM }, { from: { chatId: TOPIC } })).rejects.not.toBeInstanceOf(OpenOffline); });
    } finally { state.fileLookupFails = null; state.fileLookupPending = null; link.os(true); }
  });

  it('keeps a definite answer (not found) as that answer when the line drops as it comes', async () => {
    const pending = Promise.withResolvers<void>();
    state.fileLookupPending = pending.promise;
    state.fileLookupAnswer = { success: false, error: 'File reference is unavailable', code: 'not-found' };
    try {
      await act(async () => {
        const asking = openLinkTarget({ kind: 'file', itemId: ITEM }, { from: { chatId: TOPIC } });
        const answered = expect(asking).rejects.toSatisfy((error: unknown) => !(error instanceof OpenOffline) && !(error instanceof OpenSuperseded));
        await vi.waitFor(() => expect(state.fileLookup).toHaveBeenCalled());
        link.os(false);
        pending.resolve();
        await answered;
      });
    } finally { state.fileLookupAnswer = null; state.fileLookupPending = null; link.os(true); }
  });

  it('opens a sender inside the source group or beside the current layout when requested', async () => {
    await act(async () => {
      await expect(openLinkTarget({ kind: 'sender', userId: sender.id, sourceChatId: TOPIC })).resolves.toBe('own');
      await expect(openLinkTarget({ kind: 'sender', userId: sender.id, sourceChatId: TOPIC, beside: true })).resolves.toBe('own');
    });
    expect(openSender.mock.calls).toEqual([[sender, GROUP], [sender, undefined, true]]);
  });

  it('reports the placement of an App link using the requested tab', async () => {
    const app = { kind: 'app' as const, extensionId: 'fixture-app', tab: 'detail', path: '', query: {} };
    await act(async () => {
      await expect(openLinkTarget({ ...app, place: null })).resolves.toBe('own');
      await expect(openLinkTarget({ ...app, place: { chat: TOPIC } })).resolves.toEqual({ chat: TOPIC });
    });
    expect(openOwnApp).toHaveBeenCalledWith('fixture-app', 'detail');
    expect(openApp).toHaveBeenCalledWith(TOPIC, 'fixture-app', 'detail');
  });

  it('propagates a beside request when opening a plain conversation', async () => {
    await act(async () => { await openLinkTarget({ kind: 'chat', chatId: TOPIC, beside: true }); });
    expect(openChat).toHaveBeenCalledWith(TOPIC, true);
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
