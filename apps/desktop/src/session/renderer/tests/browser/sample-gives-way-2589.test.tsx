/**
 * #2589 发出示例里的第一句,示例变成群:示例那一行让位给群那一行,必须落在同一次 DOM 更新里 —— ❌ 一刻两行都在,❌ 一刻两行都不在。
 * 真 Chromium、两棵 React 树(壳画聊天列表进侧栏那一格,会话页画列表尾巴上的示例行),像真机验收那样每次 DOM 变动记一次行。
 * 群那一行在群进了聊天列表(壳那棵树)时出现。账号上记群那一下故意不答:让位 ❌ 等它。
 */
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { until } from '../../../../../../../tests/support/awaitCondition';

const chatStore = vi.hoisted(() => {
  type Chat = { id: string; kind: 'group'; name: string; first_unread: null; calls: number; first_call: null; is_muted: boolean };
  let snapshot = { chats: [] as Chat[], loadingChats: false };
  const listeners = new Set<() => void>();
  return {
    get: () => snapshot,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    set: (chats: Chat[]) => { snapshot = { chats, loadingChats: false }; for (const listener of listeners) listener(); },
    group: (id: string): Chat => ({ id, kind: 'group', name: id, first_unread: null, calls: 0, first_call: null, is_muted: false }),
  };
});
const OWNER = vi.hoisted(() => ({ ownerId: 'u1', ownerName: 'Ana', ownerAvatar: null }));

// 壳那棵树:真的 ChatListSlotHost(它把聊天列表画进侧栏那一格、把 listedGroups 发给会话页);聊天列表的行用一个替身,
// 和真的一样从同一份聊天 store 读、在同一次渲染里画。
vi.mock('@/store/chatContext', async () => {
  const { useSyncExternalStore } = await import('react');
  return { useChatStore: () => useSyncExternalStore(chatStore.subscribe, chatStore.get) };
});
vi.mock('@/components/ChatListPanel', async () => {
  const { useSyncExternalStore } = await import('react');
  return {
    ChatListPanel: () => {
      const { chats } = useSyncExternalStore(chatStore.subscribe, chatStore.get);
      return <>{chats.map((chat) => <div key={chat.id} data-row={`chat:${chat.id}`} />)}</>;
    },
  };
});
vi.mock('@/components/chat/InnerSidebarTopics', () => ({ InnerSidebarTopics: () => null }));
vi.mock('@/hooks/useNativeAgentChats', () => ({ useNativeAgentChats: <T,>(chats: T) => chats }));
vi.mock('@/hooks/useMarkChatsRead', () => ({ useMarkChatsRead: () => () => {} }));
vi.mock('@/lib/shellIdentity', async (original) => ({ ...(await original<object>()), useShellIdentity: () => OWNER }));
// 会话页这棵树:真的 SidebarOneList 与 useSampleProject;行本身用替身(这里只数行)。
vi.mock('@/lib/sampleProject', () => ({
  readSampleProject: async () => ({ version: 1, dismissed: false }),
  subscribeSampleProject: () => () => {},
  dismissSampleProject: async () => {},
}));
vi.mock('@renderer/features/sidebar/sample-project-row', () => ({ SampleProjectSidebar: () => <div data-row="sample" />, openSampleProject: () => {} }));
vi.mock('@renderer/features/sidebar/one-list-session-row', () => ({ OneListSessionRow: () => null, oneListSessionLit: () => false }));
vi.mock('@renderer/lib/stores/app-state', () => ({
  // The one list's walk ends (Mod+↓/↑) read navigation only when walked.
  appState: { navigation: { currentViewId: 'session', navigate: () => {} } },
  sidebarStore: { sessionsWithoutAgent: [] },
}));
// Modules app-state's construction loads read the singleton through app-state-ref: route it to the stand-in above.
vi.mock('@renderer/lib/stores/app-state-ref', async () => {
  const actual = await import('@renderer/lib/stores/app-state');
  return { appState: actual.appState, sidebarStore: actual.sidebarStore, bindAppState: () => {} };
});

const { ChatListSlotHost } = await import('@/components/ChatListSlotHost');
const { SidebarOneList } = await import('@renderer/features/sidebar/sidebar-one-list');
const { convertSampleProject, resetSampleConversion, sampleConversion } = await import('@renderer/features/sample-project/sample-conversion');
const { whenGroupRowShown } = await import('@renderer/features/sample-project/sample-group-row');
import type { SampleConversionDeps } from '@renderer/features/sample-project/sample-conversion';

let session: HTMLDivElement;
let shell: HTMLDivElement;
let sessionRoot: Root;
let shellRoot: Root;
let observer: MutationObserver | null = null;

const rows = () => [...session.querySelectorAll<HTMLElement>('[data-row]')].map((row) => row.dataset.row ?? '');

beforeEach(async () => {
  resetSampleConversion();
  chatStore.set([chatStore.group('chat-old')]);
  session = document.body.appendChild(document.createElement('div'));
  shell = document.body.appendChild(document.createElement('div'));
  sessionRoot = createRoot(session);
  shellRoot = createRoot(shell);
  sessionRoot.render(<SidebarOneList />);
  shellRoot.render(<ChatListSlotHost />);
  await until('the chat list and the sample are drawn', () => rows().join(' | ') === 'chat:chat-old | sample');
});

afterEach(() => {
  observer?.disconnect();
  observer = null;
  shellRoot.unmount();
  sessionRoot.unmount();
  shell.remove();
  session.remove();
});

/** Turns the sample into a group `chat-new`; recording that group on the account never answers. */
function convert(opened: string[]) {
  const deps: SampleConversionDeps = {
    owner: OWNER.ownerId,
    signedIn: () => true,
    readKey: async () => ({ version: 1, dismissed: false }),
    recordProject: async () => {},
    recordGroup: () => new Promise<void>(() => {}),
    dismiss: async () => {},
    dismissFailed: () => {},
    projectExists: () => false,
    defaultDirectory: async () => '/Users/p/projects',
    pathTaken: async () => false,
    createProject: async () => 'project-1',
    projectFolder: async () => 'project-1:folder',
    writeFile: async () => {},
    createGroup: async () => 'chat-new',
    whenRowShown: (chatId, open) => whenGroupRowShown(chatId, open, 10_000),
    handOff: (chatId) => { opened.push(chatId); },
    logError: () => {},
  };
  void convertSampleProject(deps, { name: '周末去杭州', files: [] });
}

/** Every DOM update from here on, as the rows it leaves. */
function recordRows(): string[][] {
  const seen: string[][] = [];
  observer = new MutationObserver(() => seen.push(rows()));
  observer.observe(session, { childList: true, subtree: true });
  return seen;
}

function expectOneOfTheTwo(seen: string[][], groupRow: string) {
  expect(seen.length).toBeGreaterThan(0);
  for (const frame of seen) {
    const both = frame.includes('sample') && frame.includes(groupRow);
    const neither = !frame.includes('sample') && !frame.includes(groupRow);
    expect(both || neither, `rows in one update: ${frame.join(' | ')}`).toBe(false);
  }
  expect(seen.at(-1)).toContain(groupRow);
}

it('the group arriving in the chat list: the sample row is gone in that same update, and the group is opened in it', async () => {
  const opened: string[] = [];
  convert(opened);
  await until('the group is made', () => sampleConversion.chatId === 'chat-new');
  const seen = recordRows();
  // Realtime brings the new group into the shell's chat list, outside any React event.
  setTimeout(() => chatStore.set([chatStore.group('chat-new'), chatStore.group('chat-old')]), 0);
  await until('the group row is drawn', () => rows().includes('chat:chat-new'));
  await until('the observer has reported', () => seen.length > 0);
  expectOneOfTheTwo(seen, 'chat:chat-new');
  expect(opened).toEqual(['chat-new']);
  expect(sampleConversion.status).toBe('handed-off');
});
