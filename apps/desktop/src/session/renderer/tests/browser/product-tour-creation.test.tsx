import { HomeColumnBody } from '@renderer/features/sidebar/inner-sidebar';
import { FoldThisColumn } from '@renderer/features/sidebar/inner-sidebar-fold';
import { runInAction } from 'mobx';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act, type ReactNode } from 'react';
import { cdp, page, userEvent } from 'vitest/browser';
import { chat, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness';
import { ChatComposer } from '@gugu/session-ui/react/components';
import { ProductTour } from '@/components/productTour/ProductTour';
import { ChatMessageComposer } from '@/components/chat/ChatMessageComposer';
import { CreateGroupChatSheet } from '@/components/CreateGroupChatModal';
import { ChatRow } from '@/components/chat/chatList/ChatRow';
import { ChatStoreProvider, useChatStore, useDraftStore } from '@/store/chatContext';
import { readChatDrafts, writeChatDraft } from '@/store/chatDraftStorage';
import { until } from '../../../../../../../tests/support/awaitCondition';
import '@/i18n/registerMessagingCatalog';
import { setComposerVerb, takeComposerCarry } from '@/lib/composerVerbBridge';
import { TOUR_STEPS } from '@/lib/productTour';
import { prepareProductTourTask, readProductTourTask, setProductTourCreation } from '@/lib/productTourTask';
import { UI_EVENTS } from '@/lib/uiEvents';
import { GROUP_BUILD_STEPS, GROUP_INSIDE_STEPS } from '@/lib/groupTour';
import { followRendererSession, queryClient } from '@/lib/replica';
import { i18n } from '@/i18n';
import { agentInstallationStatus } from '@renderer/lib/stores/agent-replicas';
import { composerDrafts } from '@renderer/features/sessions/composer-drafts';
import { GroupAgentChatBody } from '@renderer/features/sessions/group-agent-creation';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import '@/styles/tokens.css';
import '@renderer/index.css';

const fixture = vi.hoisted(() => ({
  openFolder: vi.fn(async (_machine: string | null, path: string) => ({
    projectId: 'tour-fixture-project', folder: { workspaceId: 'tour-fixture-workspace', projectId: 'tour-fixture-project', path },
  })),
  chooseDirectory: vi.fn(async () => null),
  unlink: vi.fn(), offline: false,
  paths: ['/tour-fixture/first-folder', '/tour-fixture/second-folder'],
}));
vi.mock('@/lib/groups/inviteConfirm', async original => ({ ...await original<object>(), confirmNewAgent: async () => ({ confirmed: false }) }));
vi.mock('@renderer/features/sessions/open-folder-project', () => ({ openFolderProject: fixture.openFolder }));
vi.mock('@renderer/features/sessions/group-agent-folder', async original => ({
  ...await original<object>(), useGroupFolderMemory: () => ({ userId: null, memory: { state: 'value', value: null, stale: false, error: null } }),
}));
vi.mock('@renderer/lib/ipc', async original => {
  const actual = await original<typeof import('@renderer/lib/ipc')>();
  return { ...actual, rpc: new Proxy(actual.rpc, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);
      if (key !== 'app') return value;
      return new Proxy(value, { get: (app, method, accessor) => method === 'openSelectDirectoryDialog'
        ? fixture.chooseDirectory : Reflect.get(app, method, accessor) });
    },
  }) };
});
// The separately bundled composer does not share the shell's module-local stack.
vi.mock('@/components/ui/sheetStack', async original => ({ ...await original<object>(), isSheetOpen: () => false }));
vi.mock('@/lib/productTour', async original => ({ ...await original<object>(), saveProductTourState: vi.fn(async () => {}) }));
vi.mock('@/lib/guguLinks', async original => ({ ...await original<object>(), followLink: vi.fn() }));
vi.mock('@gugu/core/cloud/config', async original => ({
  ...await original<object>(), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key',
}));
vi.mock('@/lib/groups/groupMounts', async original => ({
  ...await original<object>(), unmountFolder: fixture.unlink, useAgentCreationMounts: () => ({ state: 'value',
    value: fixture.paths.map(path => ({ chatId: TOUR_GROUP, deviceId: 'tour-local-computer', path, createdAt: '' })).concat(fixture.offline
      ? [{ chatId: TOUR_GROUP, deviceId: 'office', path: fixture.paths[0]!, createdAt: '' }] : []),
    stale: false, error: null }),
}));
vi.mock('@renderer/features/sessions/hooks/useSessionSettings', () => ({
  useSessionSettings: () => ({ settings: { state: 'value', value: { autoGenerateName: false, autoApproveByDefault: false, includeIssueContextByDefault: false } }, reload: vi.fn() }),
}));
vi.mock('@/store/thisDevice', async original => ({
  ...await original<object>(), useThisDeviceId: () => 'tour-local-computer',
}));
await import('@renderer/lib/stores/app-state');

const user = { id: 'tour-user', nickname: 'Tour User' };
let harness: ReturnType<typeof createReactHarness>;
beforeEach(async () => {
  vi.clearAllMocks();
  await page.viewport(1200, 900);
  await i18n.changeLanguage('zh-CN');
  harness = createReactHarness();
});
afterEach(() => {
  harness.cleanup();
  setComposerVerb(TOUR_GROUP, null);
  takeComposerCarry(TOUR_GROUP);
  composerDrafts.discard(`task:${TOUR_GROUP}`);
  for (const id of [TOUR_GROUP, OTHER_GROUP]) writeChatDraft(user.id, id, { text: '', mentions: [] });
});

const TOUR_GROUP = '00000000-0000-4000-8000-000000000733';
const OTHER_GROUP = '00000000-0000-4000-8000-000000000734';
const group = chat({ id: TOUR_GROUP, kind: 'group', name: 'Tour group' });
const groupRowActions = { activate: vi.fn(), pin: vi.fn(), unpinFromSidebar: vi.fn(), setNotificationLevel: vi.fn(), remove: vi.fn(), select: vi.fn(), toggle: vi.fn(), focus: vi.fn(), keyDown: vi.fn() };
const onSend = vi.fn(async () => {});
const taskKey = `task:${TOUR_GROUP}`;
const GROUP_GUIDE = [...GROUP_BUILD_STEPS, ...GROUP_INSIDE_STEPS];

function PersistedConversationDrafts({ children }: { children: ReactNode }) {
  const store = useChatStore();
  const drafts = useDraftStore(user.id);
  return <ChatStoreProvider value={{ ...store, ...drafts }}>{children}</ChatStoreProvider>;
}

function SidebarDraftRow() {
  const { drafts } = useChatStore('drafts');
  return <ChatRow chat={group} unreadCount={0} isActive draft={drafts[TOUR_GROUP]} tabIndex={-1} actions={groupRowActions} />;
}

async function openGuidedGroupComposer(onDone = vi.fn(), replay = false, showChat = false, firstAgent = false) {
  followRendererSession('SIGNED_IN', user.id);
  agentInstallationStatus.set([null], []);
  if (firstAgent) {
    const open = (event: Event) => {
      if ((event as CustomEvent<{ chatId: string }>).detail.chatId === TOUR_GROUP)
        setComposerVerb(TOUR_GROUP, 'task', undefined, { name: 'Tour group', joinable: true })
    }
    window.addEventListener(UI_EVENTS.createAgentInGroup, open);
    onTestFinished(() => window.removeEventListener(UI_EVENTS.createAgentInGroup, open));
  }
  harness.container.className = 'gugu-skin';
  harness.container.style.cssText = 'display:flex;width:1000px;height:760px;';
  await renderWithAppProviders(harness, <SessionLocalizationProvider><QueryClientProvider client={queryClient}><PersistedConversationDrafts>
    <div data-inner-sidebar-chat={TOUR_GROUP} style={{ width: 180, paddingTop: 24 }}>
      <button data-inner-head-create="" data-testid="tour-group-create"
        onClick={() => setComposerVerb(TOUR_GROUP, 'task', undefined, { name: 'Tour group', joinable: true })}>创建智能体</button>
      {showChat && <SidebarDraftRow />}
    </div>
    {showChat
      ? <div data-chat-slot={TOUR_GROUP} className="flex min-w-0 flex-1"><GroupAgentChatBody chatId={TOUR_GROUP}>
          <ChatMessageComposer chatId={TOUR_GROUP} isGroupChat currentUserId={user.id} onSend={onSend} />
        </GroupAgentChatBody></div>
      : <GroupAgentChatBody chatId={TOUR_GROUP}><div>Tour group</div></GroupAgentChatBody>}
    <ProductTour userId={user.id} steps={firstAgent ? TOUR_STEPS : GROUP_GUIDE} start={firstAgent ? "task" : "agent"} chatId={TOUR_GROUP} replay={replay} onDone={onDone} />
  </PersistedConversationDrafts></QueryClientProvider></SessionLocalizationProvider>, { auth: user, contacts: {} });
  if (!firstAgent) {
    await expect.element(page.getByTestId('product-tour-step-agent')).toBeVisible();
    await userEvent.click(page.getByTestId('tour-group-create'));
  }
  await expect.element(page.getByTestId('product-tour-step-task')).toBeVisible();
}

describe('creation steps give the active surface precedence', () => {
  it('opens the real creation composer directly at 4 / 6 and leaves its empty new-agent box after skipping', async () => {
    const onDone = vi.fn();
    await openGuidedGroupComposer(onDone, false, false, true);
    await expect.element(page.getByTestId('product-tour-step-task')).toHaveTextContent('4 / 6');
    const editor = page.getByTestId('prompt-editor');
    await expect.element(editor).toHaveTextContent('说明.md');
    await userEvent.click(page.getByTestId('product-tour-skip'));
    expect(onDone).toHaveBeenCalledExactlyOnceWith('skipped');
    await expect.element(page.getByTestId('task-dispatch-cancel')).toBeVisible();
    expect(composerDrafts.get(taskKey)).toBe('');
    await expect.poll(() => editor.element().textContent?.trim()).toBe('');
    await expect.element(editor).toHaveAttribute('data-placeholder', translateSessionMessage('groupAgent.placeholder'));
  });

  it('wraps the full creation failure reason instead of clipping it', async () => {
    await openGuidedGroupComposer(vi.fn(), false, false, true);
    const task = readProductTourTask(TOUR_GROUP)!;
    const noticeTitle = '智能体无法启动：'.repeat(12) + '错误详情结束';
    await act(async () => setProductTourCreation(task, { failed: true, noticeTitle }));
    const title = page.getByRole('heading', { name: `没建成：${noticeTitle}` });
    await expect.element(title).toBeVisible();
    const range = document.createRange();
    range.selectNodeContents(title.element());
    const box = title.element().getBoundingClientRect();
    const lines = [...range.getClientRects()].filter(rect => rect.width > 0);
    expect(new Set(lines.map(rect => rect.top)).size).toBeGreaterThan(1);
    expect(lines.every(rect => rect.right <= box.right + 1)).toBe(true);
  });

  it('does not end the guide when Chromium delivers Escape during group-name composition', async () => {
    const onDone = vi.fn();
    const onClose = vi.fn();
    await renderWithAppProviders(harness, <>
      <CreateGroupChatSheet open onClose={onClose} onCreated={vi.fn()} />
      <ProductTour userId={user.id} steps={TOUR_STEPS} start="name" onDone={onDone} />
    </>, { auth: user, contacts: {} });
    await expect.element(page.getByTestId('product-tour-step-name')).toBeVisible();
    const field = page.getByTestId('create-group-name');
    await userEvent.click(field);
    const composing = vi.fn();
    const input = field.element() as HTMLInputElement;
    input.addEventListener('compositionstart', composing, { once: true });
    await cdp().send('Input.imeSetComposition', { text: '测试', selectionStart: 2, selectionEnd: 2 });
    expect(composing).toHaveBeenCalledOnce();
    await userEvent.keyboard('{Escape}');
    expect(onDone).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    await expect.element(page.getByTestId('product-tour-step-name')).toBeVisible();
    await cdp().send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
  });

  it('Escape closes the step 5 folder menu before it can end the guide', async () => {
    const onDone = vi.fn();
    await openGuidedGroupComposer(onDone);
    const trigger = page.getByTestId('group-agent-folder-trigger');
    await userEvent.click(trigger);
    await expect.element(trigger).toHaveAttribute('aria-expanded', 'true');
    await expect.element(page.getByTestId('group-agent-other-folder')).toBeVisible();
    await expect.element(page.getByTestId('product-tour-step-task')).not.toBeVisible();
    await userEvent.keyboard('{Escape}');
    expect(onDone).not.toHaveBeenCalled();
    await expect.element(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect.element(page.getByTestId('product-tour-step-task')).toBeVisible();
    await userEvent.keyboard('{Escape}');
    expect(onDone).toHaveBeenCalledExactlyOnceWith('skipped');
    expect(composerDrafts.get(taskKey)).toBe('');
  });

  it('clicks a listed folder, its computer submenu, and the expert menu while step 5 is active', async () => {
    await openGuidedGroupComposer();
    const trigger = page.getByTestId('group-agent-folder-trigger');
    await userEvent.click(trigger);
    await userEvent.click(page.getByText('second-folder', { exact: true }));
    await expect.element(trigger).toHaveAttribute('title', fixture.paths[1]!);
    expect(fixture.openFolder).toHaveBeenCalledWith(null, fixture.paths[1]);
    await expect.element(page.getByTestId('prompt-editor')).toHaveFocus();
    await expect.element(page.getByTestId('product-tour-step-task')).toBeVisible();

    await userEvent.click(trigger);
    await userEvent.hover(page.getByTestId('group-agent-other-folder'));
    await userEvent.click(page.getByRole('menuitem', { name: translateSessionMessage('session.deviceLocal'), exact: true }));
    expect(fixture.chooseDirectory).toHaveBeenCalledOnce();
    await expect.element(page.getByTestId('product-tour-step-task')).toBeVisible();

    const expert = page.getByTestId('composer-expert-trigger');
    await userEvent.click(expert);
    await userEvent.click(page.getByTestId('composer-expert-none'));
    await expect.element(expert).toHaveAttribute('aria-expanded', 'false');
    await expect.element(page.getByTestId('product-tour-step-task')).toBeVisible();
  });

  it('keeps the expert menu open when the folder menu finishes closing just after it opens', async () => {
    // The folder menu keeps fading until the expert menu opens, then leaves before focus has entered the new menu.
    document.documentElement.style.setProperty('--dur-fast', '20s');
    onTestFinished(() => { document.documentElement.style.removeProperty('--dur-fast'); });
    await openGuidedGroupComposer();
    const expert = page.getByTestId('composer-expert-trigger');
    const otherFolder = page.getByTestId('group-agent-other-folder');
    await userEvent.click(page.getByTestId('group-agent-folder-trigger'));
    const folderMenu = otherFolder.element().closest('[role="menu"]')!;
    await userEvent.click(page.getByText('second-folder', { exact: true }));
    const opened = new MutationObserver(() => {
      if (expert.element().getAttribute('aria-expanded') === 'true') folderMenu.getAnimations({ subtree: true }).forEach(animation => animation.finish());
    });
    opened.observe(expert.element(), { attributes: true, attributeFilter: ['aria-expanded'] });
    onTestFinished(() => opened.disconnect());
    await userEvent.click(expert);
    await expect.element(otherFolder).not.toBeInTheDocument();
    await expect.poll(() => page.getByTestId('composer-expert-menu').element().contains(document.activeElement)).toBe(true);
    await expect.element(expert).toHaveAttribute('aria-expanded', 'true');
  });

  it('operates the shared agent and model pickers through the guide overlay', async () => {
    const pickAgent = vi.fn();
    const pickModel = vi.fn();
    await renderWithAppProviders(harness, <SessionLocalizationProvider>
      <div data-agent-creation-layer={TOUR_GROUP} style={{ position: 'fixed', bottom: 24, left: 280, width: 720 }}>
        <div data-testid="group-agent-creation-composer">
          <ChatComposer onSubmit={vi.fn()} onAgentChange={pickAgent} onModelChange={pickModel}
            agentOptions={[{ id: 'codex', name: 'Codex' }, { id: 'claude', name: 'Claude Code' }]} selectedAgent="codex"
            modelOptions={{ first: { name: 'First Model' }, second: { name: 'Second Model' } }} selectedModel="first" />
        </div>
      </div>
      <ProductTour userId={user.id} steps={TOUR_STEPS} start="task" chatId={TOUR_GROUP} onDone={vi.fn()} />
    </SessionLocalizationProvider>, { auth: user, contacts: {} });
    await expect.element(page.getByTestId('product-tour-step-task')).toBeVisible();
    await userEvent.click(page.getByTestId('composer-agent-trigger'));
    await userEvent.click(page.getByText('Claude Code', { exact: true }));
    expect(pickAgent).toHaveBeenCalledWith('claude');
    await expect.element(page.getByTestId('product-tour-step-task')).toBeVisible();

    await userEvent.click(page.getByTestId('composer-model-trigger'));
    await userEvent.click(page.getByText('Second Model', { exact: true }));
    expect(pickModel.mock.calls[0]?.[0]).toBe('second');
    await expect.element(page.getByTestId('product-tour-step-task')).toBeVisible();
  });

  it('the real creation composer × returns to step 4 and lets the same entry reopen step 5', async () => {
    await openGuidedGroupComposer();
    await userEvent.click(page.getByTestId('task-dispatch-cancel'));
    await expect.element(page.getByTestId('group-agent-creation-composer')).not.toBeInTheDocument();
    await expect.element(page.getByTestId('product-tour-step-agent')).toBeVisible();
    await userEvent.click(page.getByTestId('tour-group-create'));
    await expect.element(page.getByTestId('product-tour-step-task')).toBeVisible();
  });
});

function ordinaryText() {
  return harness.container.querySelector('[data-chat-composer-host] [contenteditable]')?.textContent ?? '';
}

function sidebarText() {
  return harness.container.querySelector(`[data-chat-row="${TOUR_GROUP}"]`)?.textContent ?? '';
}

describe('step 5 keeps only user-owned drafts', () => {
  it('cancel removes untouched text before it can reach ordinary chat', async () => {
    writeChatDraft(user.id, OTHER_GROUP, { text: 'unrelated chat draft' });
    await openGuidedGroupComposer(vi.fn(), true, true);
    const draft = composerDrafts.forKey(taskKey);
    expect(draft.prompt).toContain('说明.md');
    // The text is synthetic, but the selected attachment is the person's.
    const file = new File(['notes'], 'notes.txt', { type: 'text/plain' });
    await act(async () => draft.setPending([{ file, chip: { id: 'file', name: file.name, kind: 'file' } }]));
    await userEvent.click(page.getByTestId('task-dispatch-cancel'));
    await expect.element(page.getByTestId('group-agent-creation-composer')).not.toBeInTheDocument();
    expect(draft.prompt).toBe('');
    expect(draft.pending.map(item => item.file)).toEqual([file]);
    expect(ordinaryText()).toBe('');
    expect(sidebarText()).not.toContain('[草稿]');
    expect(readChatDrafts(user.id)).toEqual({ [OTHER_GROUP]: { text: 'unrelated chat draft' } });
    expect(harness.container.querySelector('[data-chat-composer-host] button[aria-label="发送消息"]')).toHaveProperty('disabled', true);
    expect(onSend).not.toHaveBeenCalled();
  });

  it('carries an edited-and-restored prompt through × into the real chat draft and sidebar', async () => {
    await openGuidedGroupComposer(vi.fn(), true, true);
    const original = composerDrafts.get(taskKey);
    const editor = harness.container.querySelector<HTMLElement>('[data-testid="group-agent-creation-composer"] [contenteditable]')!;
    await userEvent.click(editor);
    await userEvent.keyboard('{End}x');
    await until('the tutorial prompt was edited', () => composerDrafts.get(taskKey) !== original);
    await userEvent.keyboard('{Backspace}');
    await until('the user returned to the same wording', () => composerDrafts.get(taskKey) === original);
    await userEvent.click(page.getByTestId('task-dispatch-cancel'));
    await until('the carried edit reaches durable storage and the sidebar', () =>
      readChatDrafts(user.id)[TOUR_GROUP]?.text === original && sidebarText().includes('[草稿]'));
    expect(ordinaryText()).toBe(original);
    expect(onSend).not.toHaveBeenCalled();
  });

  it('ending replay leaves the edited task open and does not overwrite the ordinary composer draft', async () => {
    writeChatDraft(user.id, TOUR_GROUP, { text: 'my ordinary chat draft' });
    const onDone = vi.fn();
    await openGuidedGroupComposer(onDone, true, true);
    const original = composerDrafts.get(taskKey);
    const editor = harness.container.querySelector<HTMLElement>('[data-testid="group-agent-creation-composer"] [contenteditable]')!;
    await userEvent.click(editor);
    await userEvent.keyboard('{End}x');
    await until('the tutorial prompt was edited', () => composerDrafts.get(taskKey) !== original);
    const edited = composerDrafts.get(taskKey);
    await expect.element(page.getByTestId('product-tour-next')).not.toBeInTheDocument();
    await userEvent.click(page.getByTestId('product-tour-skip'));
    expect(onDone).toHaveBeenCalledExactlyOnceWith('skipped');
    await expect.element(page.getByTestId('group-agent-creation-composer')).toBeVisible();
    await expect.element(page.getByTestId('product-tour-step-task')).not.toBeInTheDocument();
    expect(composerDrafts.get(taskKey)).toBe(edited);
    expect(readChatDrafts(user.id)[TOUR_GROUP]?.text).toBe('my ordinary chat draft');
    expect(ordinaryText()).toBe('my ordinary chat draft');
    expect(sidebarText()).toContain('[草稿] my ordinary chat draft');
    expect(onSend).not.toHaveBeenCalled();
  });
});
async function openFromDesktopGroupHead() {
  followRendererSession('SIGNED_IN', user.id);
  agentInstallationStatus.set([null], []);
  harness.container.className = 'gugu-skin';
  harness.container.style.cssText = 'display:flex;width:1000px;height:760px;';
  await renderWithAppProviders(harness, <SessionLocalizationProvider><QueryClientProvider client={queryClient}>
    <div style={{ width: 220 }}><FoldThisColumn.Provider value={vi.fn()}>
      <HomeColumnBody home={{ kind: 'group', chatId: TOUR_GROUP }} active place="group" />
    </FoldThisColumn.Provider></div>
    <GroupAgentChatBody chatId={TOUR_GROUP}><div>Tour group</div></GroupAgentChatBody>
  </QueryClientProvider></SessionLocalizationProvider>, { auth: user, contacts: {} });
  await userEvent.click(page.getByRole('button', { name: translateSessionMessage('sidebar.createAgent') }));
  const editor = page.getByTestId('group-agent-creation-composer').getByTestId('prompt-editor');
  await expect.element(editor).toBeVisible();
  return editor.element();
}

it.each(['', 'ab'])('focuses a new group agent before composition (prefix "%s")', async prefix => {
  const editor = await openFromDesktopGroupHead();
  expect.soft(editor).toHaveFocus();
  // Send to the current focus, never click or type into the editor by locator.
  if (prefix) await userEvent.keyboard(prefix);
  await cdp().send('Input.imeSetComposition', { text: '夜测', selectionStart: 2, selectionEnd: 2 });
  await cdp().send('Input.insertText', { text: '夜测' });
  expect(editor).toHaveTextContent(prefix + '夜测');
});

it('leaves the group tour in charge of focus', async () => {
  onTestFinished(prepareProductTourTask({ chatId: TOUR_GROUP, prompt: 'tour' }));
  expect(await openFromDesktopGroupHead()).not.toHaveFocus();
});


it('can remove an offline folder from the group picker without selecting it or losing the draft', async () => {
  fixture.offline = true;
  const roster = remoteHostsStore as unknown as { rosterRead: boolean };
  const previous = roster.rosterRead;
  onTestFinished(() => { runInAction(() => { roster.rosterRead = previous; }); fixture.offline = false; });
  fixture.unlink.mockRejectedValueOnce(new Error('offline')).mockImplementationOnce(async () => { fixture.offline = false; });
  await openGuidedGroupComposer(vi.fn(), false, false, true);
  await userEvent.click(page.getByTestId('product-tour-skip'));
  runInAction(() => { roster.rosterRead = true; });
  const trigger = page.getByTestId('group-agent-folder-trigger');
  const editor = page.getByTestId('prompt-editor');
  await userEvent.click(editor);
  await userEvent.keyboard('Keep this draft');
  const ask = page.getByTestId('group-folder-removal');
  const confirm = page.getByTestId('confirm-group-folder-removal');
  const request = async () => {
    await userEvent.click(trigger);
    const action = page.getByTestId('remove-group-folder');
    await expect.element(action).toBeVisible();
    const list = action.element().closest('[data-slot="folder-menu-list"]')!;
    expect(list.scrollWidth).toBeLessThanOrEqual(list.clientWidth);
    await userEvent.click(action);
    await expect.element(ask).toHaveTextContent('office · /tour-fixture/first-folder');
  };
  await request();
  await userEvent.keyboard('{Escape}');
  await expect.element(ask).not.toBeInTheDocument();
  expect(fixture.unlink).not.toHaveBeenCalled();
  await request();
  await userEvent.click(confirm);
  await expect.element(page.getByRole('alert')).toBeVisible();
  await userEvent.click(confirm);
  await expect.element(ask).not.toBeInTheDocument();
  const target = { chatId: TOUR_GROUP, deviceId: 'office', path: fixture.paths[0] };
  expect(fixture.unlink.mock.calls).toEqual([[target], [target]]);
  await expect.element(editor).toHaveTextContent('Keep this draft');
  await userEvent.click(trigger);
  await expect.element(page.getByTestId('remove-group-folder')).not.toBeInTheDocument();
  await expect.element(page.getByText('first-folder', { exact: true }).first()).toBeVisible();
  expect(fixture.openFolder.mock.calls.some(([id]) => id === 'office')).toBe(false);
});
