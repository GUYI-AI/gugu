import { log } from '@main/lib/logger';
import { setAppBridgeHost } from '../app-pages/bridge-host';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canonicalPath } from '@gugu/session-core/files';
import { IMPLICIT_SESSION_HOME_PROJECT_ID } from '@shared/core/projects/session-home-project';
import { AppFileError } from '@shared/extensions/app-files-core';
import { folderWorkspace, sessionWorkspace } from '@shared/extensions/app-runtime-protocol';
import {
  EXTENSION_BRIDGE_CHANNEL,
  EXTENSION_THEME_CHANNEL,
  type ExtensionBridgeResponse,
} from '@shared/extensions/bridge-protocol';
import type { DispatchAsk } from '@shared/extensions/app-dispatch-core';
import type { AgentReach, ExtensionCapability } from '@shared/extensions/manifest';
import type { AppHostAction } from '@shared/extensions/host-actions';
import type { LinkOpenOutcome } from '@shared/extensions/open-link';
import type { BridgeCaller } from './app-bridge-types';
import type { onAppProgramNotification } from './app-programs';
import type { agentSessionContext } from './app-agent-context';
import type { localRootOf } from './app-workspace-location';
import type { sessionMachine } from './app-programs-elsewhere';
import type { dispatchForApp } from './app-send';

const APP = 'notebook';
const PAGE = 7;
const AGENT_PAGE = 8;
const OTHER_PAGE = 9;
const BACKGROUND = 10;
const MODAL_PAGE = 11;
const WINDOW = 42;
const CHAT = '00000000-0000-4000-8000-000000000001';
const TOPIC = '00000000-0000-4000-8000-000000000002';
const AGENT = '00000000-0000-4000-8000-000000000003';
const SESSION = 'session-notes';
const member = { id: AGENT, name: 'Notes agent', kind: 'agent' };
const contents = new Map<number, ReturnType<typeof makeContents>>();
const handlers = new Map<string, (event: unknown, raw: unknown) => Promise<ExtensionBridgeResponse>>();

type ThemeRequest = { sender: { id: number }; returnValue?: unknown };
const themeHandlers = new Map<string, (request: ThemeRequest) => void>();
const programListeners: Parameters<typeof onAppProgramNotification>[0][] = [];

function makeContents(id: number, appId: string, embedderId?: number) {
  return {
    id,
    session: { extensionId: appId },
    hostWebContents: embedderId === undefined ? null : { id: embedderId },
    getURL: vi.fn(() => 'gugu://test-page'),
    isDestroyed: vi.fn(() => false),
    isFocused: vi.fn(() => true),
    focus: vi.fn(),
    once: vi.fn(),
    on: vi.fn(),
    send: vi.fn(),
  };
}

const hooks = vi.hoisted(() => ({
  preview: { partition: vi.fn(), window: vi.fn(), fixture: false },
  capabilities: new Set<ExtensionCapability>(),
  apiVersion: 26,
  background: true,
  appRoot: '',
  shell: vi.fn(),
  clipboard: vi.fn(),
  send: vi.fn<typeof dispatchForApp>(),
  members: vi.fn(),
  surfaceChat: vi.fn(),
  resourceChatOf: vi.fn<() => Promise<string>>(),
  agentSessionContext: vi.fn<typeof agentSessionContext>(),
  localRootOf: vi.fn<typeof localRootOf>(),
  sessionMachine: vi.fn<typeof sessionMachine>(),
  pick: vi.fn(),
  deviceCard: vi.fn(),
  inWindow: vi.fn(),
  appPicked: vi.fn(),
  link: vi.fn<() => Promise<LinkOpenOutcome>>(),
  linkTo: vi.fn(),
  enabled: true,
  reach: 'own' as AgentReach,
  sessionProject: vi.fn(),
  openSessionAppPages: vi.fn(),
  credentials: { request: vi.fn(), choose: vi.fn() },
  bindings: {
    get: vi.fn(), list: vi.fn(), read: vi.fn(),
    schedules: vi.fn(), control: vi.fn(), watch: vi.fn(),
  },
  agents: { visible: vi.fn(), list: vi.fn(), readHistory: vi.fn(), readElsewhere: vi.fn(), stop: vi.fn() },
  notify: vi.fn(),
  contextMenu: vi.fn(),
  chatList: vi.fn(),
  history: vi.fn(),
  search: vi.fn(),
  cloudRead: vi.fn(),
  cloudWrite: vi.fn(),
  cloudWatch: vi.fn(),
  prompts: vi.fn(),
  birthGroup: vi.fn<(sessionId: string) => Promise<{ chatId: string; asTask: boolean } | null>>(),
  isThisDevice: vi.fn<(deviceId: string) => Promise<boolean>>(),
  approved: [] as string[],
  runScript: vi.fn(),
  screens: vi.fn(),
  surfaces: { open: vi.fn(), update: vi.fn(), release: vi.fn(), post: vi.fn() },
  sessionAppPages: {
    acquire: vi.fn(), send: vi.fn(), maintain: vi.fn(), presentation: vi.fn(),
    filePayloads: vi.fn(), release: vi.fn(), mount: vi.fn(), unmount: vi.fn(),
  },
  localMachine: { sessionsIndex: vi.fn(), writeData: vi.fn() },
  remoteMachine: vi.fn(),
  files: {
    closeAppFile: vi.fn(), listAppFiles: vi.fn(), readAppFile: vi.fn(), appFileExists: vi.fn(),
    appFileDraft: vi.fn(), writeAppFileText: vi.fn(), searchAppFiles: vi.fn(), recentAppFiles: vi.fn(),
    createAppFile: vi.fn(), appFileViewPreferences: vi.fn(), removeAppFile: vi.fn(), renameAppFile: vi.fn(),
    keepAppFile: vi.fn(), makeAppFolder: vi.fn(), moveAppFile: vi.fn(), writeAppFileChunk: vi.fn(),
    revealAppFile: vi.fn(), openAppFileIn: vi.fn(), appOpenInApps: vi.fn(), stopAppFileDownload: vi.fn(),
    replaceAppFile: vi.fn(), appFilesCanDelete: vi.fn(), copyAppFile: vi.fn(),
    readAppFileText: vi.fn(), pickFilesToUpload: vi.fn(), uploadAppFiles: vi.fn(),
    downloadAppFile: vi.fn(), forwardTargets: vi.fn(), messageToShow: vi.fn(),
    mayOpen: vi.fn(), openWithTarget: vi.fn(), openerChoice: vi.fn(), ownTabChoice: vi.fn(),
  },
}));

vi.mock('electron', () => ({
  session: { fromPartition: hooks.preview.partition },
  BrowserWindow: class { constructor() { return hooks.preview.window(); } },
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, raw: unknown) => Promise<ExtensionBridgeResponse>) => handlers.set(channel, handler),
    on: (channel: string, handler: (request: ThemeRequest) => void) => themeHandlers.set(channel, handler),
  },
  webContents: { fromId: (id: number) => contents.get(id) ?? null },
  shell: { openExternal: hooks.shell },
  clipboard: { writeText: hooks.clipboard },
}));
vi.mock('../app-pages/webview', async load => ({
  ...await load<typeof import('../app-pages/webview')>(),
  resolveAppBridgePreload: () => '/synthetic-preload.js',
}));
vi.mock('./account-apps-machine', () => ({ appPicked: hooks.appPicked }));
vi.mock('./app-look-picture', () => ({
  endPictures: vi.fn(),
  pictureOf: async () => ({ mimeType: 'image/png', data: 'fake-picture' }),
}));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock('../app-pages/partitions', () => ({
  appIdForSession: (session: { extensionId: string }) => session.extensionId,
  isAppSessionConfigured: () => true,
}));
vi.mock('./app-background-registry', () => ({
  appBackgroundWebContentsId: (id: string) => id === APP && hooks.background ? BACKGROUND : null,
}));
vi.mock('./app-workspace-location', async (load) => ({
  ...await load<typeof import('./app-workspace-location')>(),
  localRootOf: hooks.localRootOf,
}));
vi.mock('./apps-root', () => ({
  windowAppSelection: () => null,
  pageStorageAccount: () => null,
  appsService: () => ({
    get: () => ({ manifest: { name: 'Notebook', ...(hooks.preview.fixture ? { contributes: { tabs: [{ name: 'card', entry: 'card.html', widget: { height: 120 } }] } } : {}), apiVersion: hooks.apiVersion, ...(hooks.appRoot ? { defaultLocale: 'en' } : {}) }, rootDir: hooks.appRoot }),
    grantedCapabilities: () => [...hooks.capabilities],
    hasCapability: (_id: string, capability: ExtensionCapability) => hooks.capabilities.has(capability),
    origins: () => ({ [APP]: 'market' }),
    isInstalled: () => true,
    isEnabled: () => hooks.enabled,
    agentReach: () => hooks.reach,
    approvedScripts: () => hooks.approved,
    approveScripts: (_id: string, digests: string[]) => { hooks.approved = [...new Set([...hooks.approved, ...digests])]; },
  }),
}));
vi.mock('./app-files', async (load) => ({
  ...await load<typeof import('./app-files')>(),
  resourceChatOf: hooks.resourceChatOf,
  surfaceChatOf: hooks.surfaceChat,
  chatMembersOf: hooks.members,
  chatsOf: hooks.chatList,
  ownDeviceCard: hooks.deviceCard,
  ...hooks.files,
}));
vi.mock('./app-send', () => ({
  dispatchForApp: hooks.send,
  messagesForApp: { history: hooks.history, search: hooks.search },
  cloudForApp: { read: hooks.cloudRead, write: hooks.cloudWrite, watch: hooks.cloudWatch },
}));
vi.mock('./app-bridge-relay', async (load) => ({
  ...await load<typeof import('./app-bridge-relay')>(),
  pickDispatchTarget: hooks.pick,
  invokeInEmbedder: hooks.inWindow,
}));
vi.mock('./gugu-links', () => ({ openLink: hooks.link, linkTo: hooks.linkTo }));
vi.mock('./projection-session', () => ({ projectionSessionProject: hooks.sessionProject }));
vi.mock('../sessions/session-orchestration', () => ({ openSessionAppPagesOfApp: hooks.openSessionAppPages }));
vi.mock('./app-credentials-instance', () => ({ appCredentials: hooks.credentials }));
vi.mock('./app-unread-bindings', () => ({
  appUnreadBinding: hooks.bindings.get,
  appBindingList: hooks.bindings.list,
  appBindingRead: hooks.bindings.read,
}));
vi.mock('./app-bound-schedules', () => ({
  appBoundSchedules: hooks.bindings.schedules,
  appBoundScheduleControl: hooks.bindings.control,
  watchBoundSchedules: hooks.bindings.watch,
}));
vi.mock('./app-agents', () => ({
  visibleAgentsForApp: hooks.agents.visible,
  listAgentsForApp: hooks.agents.list,
  readAgentHistoryForApp: hooks.agents.readHistory,
  readAgentHistoryElsewhere: hooks.agents.readElsewhere,
  stopAgentForApp: hooks.agents.stop,
}));
vi.mock('./app-notification-window', () => ({ showAppNotification: hooks.notify }));
vi.mock('./app-context-menu', () => ({ showAppContextMenu: hooks.contextMenu }));
vi.mock('@main/core/sessionpage/sessionpage-session-agent', () => ({
  agentIdsBySession: async () => new Map([[SESSION, `user:${AGENT}`]]),
}));
vi.mock('./app-agent-context', () => ({ agentSessionContext: hooks.agentSessionContext }));
vi.mock('./app-prompts', () => ({ promptsForApp: hooks.prompts }));
vi.mock('@main/core/sessions/session-birth-group', () => ({ sessionBirthGroup: hooks.birthGroup }));
vi.mock('@main/core/sessions/session-family', () => ({ otherMachines: () => ({ isThisDevice: hooks.isThisDevice, runScript: hooks.runScript }) }));
vi.mock('./app-surface-host', async (load) => ({
  ...await load<typeof import('./app-surface-host')>(),
  appSurfaceScreen: hooks.screens,
  createInstalledAppSurfaces: () => hooks.surfaces,
}));
vi.mock('./session-app-page-host', async (load) => ({
  ...await load<typeof import('./session-app-page-host')>(),
  appSessionAppPages: hooks.sessionAppPages,
}));
vi.mock('./machine-verbs', () => ({ machineVerbs: hooks.localMachine }));
vi.mock('./app-programs-elsewhere', async (load) => ({
  ...await load<typeof import('./app-programs-elsewhere')>(),
  sessionMachine: hooks.sessionMachine,
  callOnSessionMachine: hooks.remoteMachine,
}));

vi.mock('./app-programs', async (load) => ({
  ...await load<typeof import('./app-programs')>(),
  onAppProgramNotification: (listener: Parameters<typeof onAppProgramNotification>[0]) => programListeners.push(listener),
}));

const {
  answerCall, answerBoundPage, bindAppCardPreview, bindAppSurface, appSurfaceBindingForTests, registerAppBridge, renderAppCardPreview, retargetAppSurface,
  unbindAppSurface, updateAppSurfaceLayout,
} = await import('./app-bridge');

registerAppBridge();

const deliver = vi.fn<(_origin: unknown, _action: AppHostAction) => Promise<{ navigated: boolean } | undefined>>();
const call = (id: number, method: string, args: Record<string, unknown> = {}, gesture = false) =>
  handlers.get(EXTENSION_BRIDGE_CHANNEL)!({ sender: contents.get(id) }, { method, args, gesture });

const filePage = () => ({ pageId: -1, extensionId: APP, handed: null });
const program: BridgeCaller = {
  extensionId: APP, kind: 'program', binding: null, pageId: -1,
  filePage, resourcePage: filePage, hear: vi.fn(),
};
const ok = (value: unknown = undefined) => ({ ok: true, value });

function bind(id = PAGE, where: Partial<Parameters<typeof bindAppSurface>[0]> = {}) {
  const appId = contents.get(id)!.session.extensionId;
  return bindAppSurface({ webContentsId: id, extensionId: appId, tabId: 'notes', tabKind: `${appId}.main`, ...where });
}

beforeEach(() => {
  vi.resetAllMocks();
  hooks.capabilities.clear();
  hooks.approved = [];
  hooks.apiVersion = 26;
  hooks.background = true;
  hooks.appRoot = '';
  hooks.enabled = true;
  hooks.preview.fixture = false;
  hooks.reach = 'own';
  deliver.mockResolvedValue(undefined);
  hooks.send.mockResolvedValue({ cancelled: true });
  hooks.members.mockResolvedValue([member]);
  hooks.surfaceChat.mockResolvedValue({ id: CHAT, name: 'Notes', kind: 'group' });
  hooks.resourceChatOf.mockResolvedValue(CHAT);
  hooks.agentSessionContext.mockResolvedValue(null);
  hooks.sessionMachine.mockResolvedValue(null);
  hooks.birthGroup.mockResolvedValue(null);
  hooks.link.mockResolvedValue({ kind: 'opened', target: { kind: 'session', sessionId: SESSION } });
  contents.set(PAGE, makeContents(PAGE, APP, WINDOW));
  contents.set(AGENT_PAGE, makeContents(AGENT_PAGE, APP));
  contents.set(OTHER_PAGE, makeContents(OTHER_PAGE, 'other-app', WINDOW));
  contents.set(BACKGROUND, makeContents(BACKGROUND, APP));
  setAppBridgeHost({
    deliver, selfGuguNumber: () => undefined,
    presentation: () => ({ locale: 'en', themeMode: 'light', fullscreen: false, windowFocused: true }),
  });
});

afterEach(() => {
  for (const id of [PAGE, AGENT_PAGE, OTHER_PAGE, MODAL_PAGE]) unbindAppSurface(id);
  setAppBridgeHost(null);
  contents.clear();
});

describe('the account drawing a group page', () => {
  // Use the real selection transition while the App bundle stays in memory.
  const select = async (id: string | null) => {
    const { selectWindowApps } = await vi.importActual<typeof import('./apps-root')>('./apps-root');
    if (selectWindowApps(id)) unbindAppSurface(PAGE);
  };
  const group = { id: CHAT, groupId: CHAT, name: 'Shared', kind: 'group' as const };
  const folder = { workspace: folderWorkspace('this-device', '/workspace/first'), machine: 'First', path: '/workspace/first', online: true };
  const open = () => bind(PAGE, { conversation: CHAT, resourceChat: CHAT });

  afterEach(() => select(null));

  it('keeps a read on refresh but reads the same group again after switching accounts', async () => {
    await select('A');
    hooks.capabilities.add('files:read');
    hooks.isThisDevice.mockResolvedValue(true);
    hooks.surfaceChat.mockResolvedValueOnce({ ...group, folders: [folder] }).mockResolvedValue(group);
    await open();
    expect(await call(PAGE, 'getContext')).toMatchObject({ value: { chat: { folders: [{ machine: 'First' }] } } });
    await select('A');
    expect(await call(PAGE, 'getContext')).toHaveProperty('value.chat.folders');
    await select('B');
    await open();
    const next = await call(PAGE, 'getContext');
    expect(next).toMatchObject({ ok: true, value: { chat: group } });
    expect(next).not.toHaveProperty('value.chat.folders');
    expect(hooks.surfaceChat).toHaveBeenCalledTimes(2);
  });

  it('neither joins an earlier visit’s read nor lets it finish into the next one', async () => {
    await select('A');
    await open();
    const started = Promise.withResolvers<void>();
    const late = Promise.withResolvers<typeof group>();
    hooks.surfaceChat.mockImplementationOnce(() => { started.resolve(); return late.promise; });
    const first = call(PAGE, 'getContext');
    await started.promise;
    await select('B');
    await select('A');
    await open();
    const again = call(PAGE, 'getContext');
    await vi.waitFor(() => expect(hooks.surfaceChat).toHaveBeenCalledTimes(2));
    late.resolve(group);
    expect(await first).toMatchObject({ ok: false });
    expect(await again).toMatchObject({ ok: true, value: { chat: { name: 'Notes' } } });
    expect(await call(PAGE, 'getContext')).toMatchObject({ value: { chat: { name: 'Notes' } } });
  });

  it('tells the background the chat sent by the window without exposing mount paths', async () => {
    await open();
    const page = appSurfaceBindingForTests(PAGE)!;
    const result = await answerBoundPage(page, false, 'sendToBackground', { message: 42 }, vi.fn(), { chat: { ...group, folders: [folder] } });
    expect(result).toEqual(ok());
    expect(contents.get(BACKGROUND)!.send).toHaveBeenCalledWith(expect.any(String), {
      type: 'from-view', message: 42, from: expect.objectContaining({ chat: group }),
    });
  });
});

describe('binding an App surface', () => {
  it('records the session workspace, handed file, and measured defaults', async () => {
    const workspace = sessionWorkspace(SESSION);
    const viewState = { selected: 'index' };
    const navigation = { canBack: false, canForward: true };
    await bind(PAGE, { workspace, filePath: 'docs/index.md', itemId: 'the-file', viewState, navigation });

    expect(appSurfaceBindingForTests(PAGE)).toMatchObject({
      extensionId: APP, tabName: 'main', tabId: 'notes', workspace,
      conversation: null, resourceChat: null, itemId: 'the-file',
      pageId: PAGE, embedderId: WINDOW, operator: { kind: 'person' },
      viewState, navigation, filePath: 'docs/index.md', metrics: { visible: true, width: 0, height: 0 },
    });
  });

  it('preserves a surface across generic rebinds and accepts new display data', async () => {
    const original = { id: 'toolbox', decorative: true, data: { caption: 'First' } };
    await bind(PAGE, { surface: original });
    await bind(PAGE);
    expect(appSurfaceBindingForTests(PAGE)?.surface).toEqual(original);

    const data = { caption: 'Updated' };
    await bind(PAGE, { surface: { id: original.id, data } });
    expect(appSurfaceBindingForTests(PAGE)?.surface).toEqual({ ...original, data });
    expect(contents.get(PAGE)?.on).toHaveBeenCalledTimes(1);
    expect(contents.get(PAGE)?.once).toHaveBeenCalledTimes(1);
  });

  it('preserves a widget binding when the host refreshes its view state', async () => {
    const widget = { messageId: 'widget-message', data: { count: 3 }, senderId: null };
    await bind(PAGE, { widget });
    await bind(PAGE, { widget, viewState: { expanded: true } });

    const binding = appSurfaceBindingForTests(PAGE);
    expect(binding?.widget).toEqual(widget);
    expect(binding?.widget).not.toBe(widget);
    expect(binding?.viewState).toEqual({ expanded: true });
  });

  it('keeps the previous native surface when a rebind changes its identity', async () => {
    await bind(PAGE, { surface: { id: 'toolbox', decorative: true } });

    await expect(bind(PAGE, { surface: { id: 'inspector', decorative: true } }))
      .rejects.toThrow('A native surface cannot change its identity or input mode');
    await expect(bind(PAGE, { surface: { id: 'toolbox', decorative: false } }))
      .rejects.toThrow('A native surface cannot change its identity or input mode');
    expect(appSurfaceBindingForTests(PAGE)?.surface).toEqual({ id: 'toolbox', decorative: true });
  });

  it('restores the old workspace when the new resource container cannot be read', async () => {
    const workspace = sessionWorkspace(SESSION);
    await bind(PAGE, { workspace });
    hooks.resourceChatOf.mockRejectedValueOnce(new Error('Could not read the resource container'));

    await expect(bind(PAGE, { conversation: TOPIC })).rejects.toThrow('Could not read the resource container');
    expect(appSurfaceBindingForTests(PAGE)).toMatchObject({ workspace, conversation: null, resourceChat: null });
  });

  it('keeps the latest rebind when an earlier resource lookup finishes later', async () => {
    await bind(PAGE, { workspace: sessionWorkspace(SESSION) });
    const pending = Promise.withResolvers<string>();
    hooks.resourceChatOf.mockReturnValueOnce(pending.promise);
    const earlier = bind(PAGE, { conversation: TOPIC });
    try {
      await vi.waitFor(() => expect(hooks.resourceChatOf).toHaveBeenCalledWith(TOPIC, { asAgent: null }));
      await bind(PAGE, { conversation: CHAT, resourceChat: CHAT, tabId: 'newer' });
    } finally {
      pending.resolve(CHAT);
      await expect(earlier).rejects.toThrow('That surface binding changed');
    }
    expect(appSurfaceBindingForTests(PAGE)).toMatchObject({ conversation: CHAT, resourceChat: CHAT, tabId: 'newer' });
  });
});

describe('extension bridge registration', () => {
  it('answers an early runtime call once its page is bound', async () => {
    vi.useFakeTimers();
    try {
      const first = call(PAGE, 'getContext');
      await bind(PAGE);
      await expect(first).resolves.toMatchObject({ ok: true, value: { tabId: 'notes' } });
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails an early runtime call after the binding wait expires', async () => {
    vi.useFakeTimers();
    try {
      const first = call(PAGE, 'getContext');
      await vi.advanceTimersByTimeAsync(5000);
      await expect(first).resolves.toEqual({ ok: false, code: 'failed', message: 'This page is not bound yet' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('delivers a program notification to its local page and background', async () => {
    await bind(PAGE);
    expect(programListeners).toHaveLength(1);
    programListeners[0]!(APP, 'notes-server', { method: 'notes/changed', params: { count: 2 } });

    const event = { type: 'programNotification', server: 'notes-server', method: 'notes/changed', params: { count: 2 } };
    expect(contents.get(PAGE)?.send).toHaveBeenCalledWith(expect.any(String), event);
    expect(contents.get(BACKGROUND)?.send).toHaveBeenCalledWith(expect.any(String), event);
  });

  it('uses the host palette at first paint and the assigned palette for an agent page', async () => {
    const colors = { background: '#f8f9fb' };
    setAppBridgeHost({
      deliver, selfGuguNumber: () => undefined,
      presentation: () => ({ locale: 'en', themeMode: 'light', themeColors: colors, fullscreen: false, windowFocused: true }),
    });
    const readTheme = (id: number) => {
      const event: ThemeRequest = { sender: { id } };
      themeHandlers.get(EXTENSION_THEME_CHANNEL)!(event);
      return event.returnValue;
    };
    expect(readTheme(PAGE)).toEqual({ theme: 'light', themeColors: colors });
  });

  it('routes modal binding, focus, and dismissal through the window drawing it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'gugu-modal-registration-'));
    const id = 'note-details';
    let opening: Promise<ExtensionBridgeResponse> | undefined;
    try {
      await writeFile(join(root, 'details.html'), '<title>Details</title>');
      hooks.appRoot = root;
      contents.set(WINDOW, makeContents(WINDOW, ''));
      contents.set(MODAL_PAGE, makeContents(MODAL_PAGE, APP, WINDOW));
      await bind(PAGE, { conversation: TOPIC, resourceChat: CHAT });
      opening = call(PAGE, 'modalOpen', { id, entry: 'details.html', title: 'Details', data: { note: 'draft' } });
      await Promise.race([
        vi.waitFor(() => expect(deliver).toHaveBeenCalledWith(expect.anything(),
          expect.objectContaining({ kind: 'openAppModal', page: expect.objectContaining({ id }) }))),
        opening.then(response => { throw new Error(`Modal closed before binding: ${JSON.stringify(response)}`); }),
      ]);

      expect(await call(WINDOW, 'modalHost', { type: 'bind', id, webContentsId: MODAL_PAGE })).toEqual(ok());
      expect(appSurfaceBindingForTests(MODAL_PAGE)).toMatchObject({
        conversation: TOPIC, resourceChat: CHAT, modal: { id, data: { note: 'draft' } }, operator: { kind: 'person' },
      });
      expect(await call(WINDOW, 'modalHost', { type: 'focus', id, edge: 'last' })).toEqual(ok());
      expect(contents.get(MODAL_PAGE)?.send).toHaveBeenCalledWith(expect.any(String), { type: 'modalFocus', edge: 'last' });
      expect(await call(WINDOW, 'modalHost', { type: 'dismiss', id })).toEqual(ok());
      await expect(opening).resolves.toEqual(ok(null));
    } finally {
      unbindAppSurface(PAGE);
      await opening;
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('retargeting an App surface', () => {
  it('keeps the same bound page and dimensions when a file is handed over', async () => {
    const workspace = sessionWorkspace(SESSION);
    await bind(PAGE, { workspace, filePath: 'first.md', itemId: 'previous' });
    const binding = appSurfaceBindingForTests(PAGE);
    const metrics = { visible: true, width: 640, height: 480, x: 8, y: 12 };
    updateAppSurfaceLayout(PAGE, metrics);

    await retargetAppSurface({
      webContentsId: PAGE, tabId: 'chapter', workspace,
      conversation: TOPIC, resourceChat: CHAT,
      filePath: 'chapter.md', itemId: 'current',
    });
    expect(appSurfaceBindingForTests(PAGE)).toBe(binding);
    expect(binding).toMatchObject({ tabId: 'chapter', workspace, conversation: TOPIC, resourceChat: CHAT, filePath: 'chapter.md', itemId: 'current', metrics });
    expect(contents.get(PAGE)?.once).toHaveBeenCalledTimes(1);

    await retargetAppSurface({ webContentsId: PAGE, tabId: 'chapter', workspace, filePath: 'chapter.md' });
    expect(binding).toMatchObject({ conversation: null, resourceChat: null, itemId: null, metrics });
  });

  it('moves a widget to its next visible message slot without changing its identity', async () => {
    const widget = { id: 'chart', originMessageId: 'origin', messageId: 'slot-one', data: { points: [4] }, senderId: null };
    await bind(PAGE, { conversation: TOPIC, resourceChat: CHAT, widget });
    const next = { ...widget, messageId: 'slot-two' };

    await retargetAppSurface({
      webContentsId: PAGE, tabId: 'notes', workspace: null, conversation: TOPIC, resourceChat: CHAT, widget: next,
    });
    expect(appSurfaceBindingForTests(PAGE)?.widget).toEqual(next);
    expect(appSurfaceBindingForTests(PAGE)?.widget).not.toBe(next);
  });

  it('keeps a widget in place when a different widget is assigned to its tab', async () => {
    const widget = { id: 'chart', originMessageId: 'origin', messageId: 'slot-one', data: {}, senderId: null };
    await bind(PAGE, { conversation: TOPIC, resourceChat: CHAT, widget });

    await expect(retargetAppSurface({
      webContentsId: PAGE, tabId: 'notes', workspace: null, conversation: TOPIC, resourceChat: CHAT,
      widget: { ...widget, id: 'other-chart' },
    })).rejects.toThrow('A message view cannot be retargeted to another widget');
    expect(appSurfaceBindingForTests(PAGE)).toMatchObject({ widget, conversation: TOPIC, resourceChat: CHAT });
  });

  it('restores the previous place when the replacement context lookup fails', async () => {
    const workspace = sessionWorkspace(SESSION);
    await bind(PAGE, { workspace, filePath: 'first.md' });
    hooks.resourceChatOf.mockRejectedValueOnce(new Error('Topic lookup failed'));

    await expect(retargetAppSurface({
      webContentsId: PAGE, tabId: 'notes', conversation: TOPIC,
    })).rejects.toThrow('Topic lookup failed');
    expect(appSurfaceBindingForTests(PAGE)).toMatchObject({ workspace, filePath: 'first.md', conversation: null });
  });

  it('retains the page opened by the most recent retarget', async () => {
    await bind(PAGE, { workspace: sessionWorkspace(SESSION) });
    const pending = Promise.withResolvers<string>();
    hooks.resourceChatOf.mockReturnValueOnce(pending.promise);

    const earlier = retargetAppSurface({ webContentsId: PAGE, tabId: 'old-intent', conversation: TOPIC });
    try {
      await vi.waitFor(() => expect(hooks.resourceChatOf).toHaveBeenCalledWith(TOPIC, { asAgent: null }));
      await retargetAppSurface({ webContentsId: PAGE, tabId: 'new-intent', conversation: CHAT, resourceChat: CHAT });
    } finally {
      pending.resolve(CHAT);
      await expect(earlier).rejects.toThrow('That surface binding changed');
    }
    expect(appSurfaceBindingForTests(PAGE)).toMatchObject({ tabId: 'new-intent', conversation: CHAT, resourceChat: CHAT });
  });
});

describe('workspace details in App context', () => {
  it('gives a local task its project and agent and reveals the working path after a file grant', async () => {
    const workspaceRoot = canonicalPath('/workspace/notes');
    const workspace = sessionWorkspace(SESSION);
    hooks.agentSessionContext.mockResolvedValue({
      sessionId: SESSION, projectId: IMPLICIT_SESSION_HOME_PROJECT_ID,
      workspaceId: 'notebook-copy', workspaceRoot, agentId: `user:${AGENT}`, model: null, modelLabel: null,
    });
    await bind(PAGE, { workspace });
    const facts = { id: workspace, sessionId: SESSION, agentId: `user:${AGENT}`, taskHome: true };
    const beforeGrant = await call(PAGE, 'getContext');
    if (!beforeGrant.ok) throw new Error(beforeGrant.message);
    expect(beforeGrant.value).toMatchObject({ workspace: facts });
    // The folder tasks with no project share is in no project: no project id, and never this computer's row id.
    expect(beforeGrant.value).not.toHaveProperty('workspace.projectId');
    expect(beforeGrant.value).not.toHaveProperty('workspace.root');

    hooks.capabilities.add('files:read');
    expect(await call(PAGE, 'getContext')).toMatchObject({ ok: true, value: { workspace: { ...facts, root: workspaceRoot } } });
  });

  it('names the chat a local task was created in', async () => {
    const workspace = sessionWorkspace(SESSION);
    hooks.agentSessionContext.mockResolvedValue({
      sessionId: SESSION, birthChatId: 'group-chat', projectId: 'local-row', workspaceId: 'w', workspaceRoot: canonicalPath('/workspace/w'), model: null, modelLabel: null,
    });
    hooks.birthGroup.mockRejectedValue(new Error('The window has no session database'));
    await bind(PAGE, { workspace });
    expect(await call(PAGE, 'getContext')).toMatchObject({ ok: true, value: { workspace: { id: workspace, chatId: 'group-chat' } } });
    expect(hooks.birthGroup).not.toHaveBeenCalled();
  });

  it('gives a remote task the machine roster facts and the chat it was created in', async () => {
    const workspace = sessionWorkspace(SESSION);
    const remote = { agentId: 'user:remote-agent', projectId: 'remote-row', chatId: 'group-chat', deviceId: 'remote-device', deviceLabel: 'Notebook server' };
    hooks.sessionMachine.mockResolvedValue(remote);
    await bind(PAGE, { workspace });

    const { projectId: _local, ...told } = remote;
    expect(await call(PAGE, 'getContext')).toMatchObject({ ok: true, value: { workspace: { id: workspace, sessionId: SESSION, ...told } } });
    expect(await call(PAGE, 'getContext')).not.toHaveProperty('value.workspace.projectId');
    expect(hooks.agentSessionContext).not.toHaveBeenCalled();
  });

  it('gives a group folder on this computer its path once the page can read files', async () => {
    const workspace = folderWorkspace('this-device', '/workspace/project-files');
    hooks.isThisDevice.mockResolvedValue(true);
    await bind(PAGE, { workspace, filePath: 'notes.md' });

    expect(await call(PAGE, 'getContext')).toMatchObject({ ok: true, value: { workspace: { id: workspace } } });
    expect(await call(PAGE, 'getContext')).not.toHaveProperty('value.workspace.root');

    hooks.capabilities.add('files:write');
    expect(await call(PAGE, 'getContext')).toMatchObject({ ok: true, value: { workspace: { id: workspace, root: '/workspace/project-files' } } });
  });
});

describe('the file a page was opened for', () => {
  it('is told read-only when it is outside the working copy, and only then', async () => {
    const workspace = folderWorkspace('this-device', '/workspace/project-files');
    hooks.isThisDevice.mockResolvedValue(true);
    hooks.localRootOf.mockResolvedValue({ workspaceRoot: canonicalPath('/workspace/project-files'), projectId: 'p', workspaceId: null });
    await bind(PAGE, { workspace, filePath: '/workspace/project-files/notes.md' });
    expect(await call(PAGE, 'getContext')).toMatchObject({ ok: true, value: { file: { workspace, id: 'notes.md' } } });
    expect(await call(PAGE, 'getContext')).not.toHaveProperty('value.file.readOnly');
    await bind(PAGE, { workspace, filePath: '/elsewhere/file-store/report.html' });
    expect(await call(PAGE, 'getContext')).toMatchObject({ ok: true, value: { file: { workspace, id: '/elsewhere/file-store/report.html', readOnly: true } } });
  });
});

describe('measuring an App surface', () => {
  it('publishes a changed clip once and ignores a repeat of the same measurement', async () => {
    await bind(PAGE);
    const page = contents.get(PAGE)!;
    const clip = { x: 4, y: 5, width: 600, height: 420 };
    const metrics = { visible: true, width: 640, height: 480, x: 0, y: 0, clip };

    updateAppSurfaceLayout(PAGE, metrics);
    expect(page.send).toHaveBeenCalledOnce();
    updateAppSurfaceLayout(PAGE, { ...metrics, clip: { ...clip } });
    expect(page.send).toHaveBeenCalledOnce();

    const clipped = { ...clip, width: 580 };
    updateAppSurfaceLayout(PAGE, { ...metrics, clip: clipped });
    expect(page.send).toHaveBeenCalledTimes(2);
    expect(page.send).toHaveBeenLastCalledWith(expect.any(String),
      expect.objectContaining({ type: 'context', context: expect.objectContaining({ layout: expect.objectContaining({ clip: clipped }) }) }));
  });

  it('returns keyboard focus to the drawing window when its focused page is hidden', async () => {
    const window = makeContents(WINDOW, '');
    contents.set(WINDOW, window);
    await bind(PAGE);

    updateAppSurfaceLayout(PAGE, { visible: false, width: 640, height: 480, occluded: true });

    expect(window.focus).toHaveBeenCalledOnce();
    const context = await call(PAGE, 'getContext');
    if (!context.ok) throw new Error(context.message);
    expect(context.value).toMatchObject({ layout: { visible: false, width: 640, height: 480 } });
    expect(context.value).not.toHaveProperty('layout.occluded');
  });

  it('has no page to update before the host binds it', () => {
    updateAppSurfaceLayout(PAGE, { visible: true, width: 640, height: 480 });
    expect(appSurfaceBindingForTests(PAGE)).toBeUndefined();
    expect(contents.get(PAGE)?.send).not.toHaveBeenCalled();
  });
});

describe('dispatch at the App host boundary', () => {
  it('uses the host-bound topic, resource chat and task when showing the picker', async () => {
    await bind(PAGE, { workspace: sessionWorkspace(SESSION), conversation: TOPIC, resourceChat: CHAT });
    expect(await call(PAGE, 'getContext')).toMatchObject({ ok: true });
    const args = { text: 'Notes', chat: 'untrusted-chat' };
    const ask: DispatchAsk = {
      draft: false, offers: ['chat'], text: 'Notes', pills: [],
      chat: { id: CHAT, name: 'Notes', members: [{ id: AGENT, name: 'Notes agent', kind: 'agent' }] },
      preselect: null, visible: false,
    };
    hooks.pick.mockResolvedValue(null);
    hooks.send.mockImplementationOnce(async (_app, _args, _page, effects) => {
      // The picker has its own protocol. Only its route to the rendering window is under test here.
      expect(await effects.pick(ask)).toBeNull();
      return { cancelled: true };
    });

    expect(await call(PAGE, 'dispatch', args, true)).toEqual(ok({ cancelled: true }));
    expect(hooks.send).toHaveBeenCalledExactlyOnceWith(APP, args, {
      chat: { id: CHAT, name: 'Notes', members: [member] },
      session: SESSION, conversation: { chat: TOPIC, files: CHAT }, folders: [],
    }, expect.objectContaining({ from: undefined }));
    expect(hooks.pick).toHaveBeenCalledExactlyOnceWith(WINDOW, ask);
  });

  it('answers in the account\'s process what a page asks of its program\'s picture and small window', async () => {
    hooks.capabilities.add('agents:tools');
    await bind(PAGE, { workspace: `session:${SESSION}` });
    const page = appSurfaceBindingForTests(PAGE)!, ask = (method: string, args: Record<string, unknown>) => answerBoundPage(page, true, method, args, vi.fn());
    expect(await ask('appSurfacePost', { message: { action: 'stop' } })).toMatchObject({ ok: true });
    expect(hooks.surfaces.post).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'page', pageId: PAGE }), { action: 'stop' });
    expect(await ask('projectionWatch', { id: 'none', watchId: 'v' })).toMatchObject({ ok: false, message: expect.stringContaining('not in this App session') });
  });

  it('keeps the group and members supplied by the drawing window for account-side dispatch', async () => {
    await bind(PAGE, { conversation: TOPIC, resourceChat: CHAT });
    const chat = { id: CHAT, name: 'On screen', kind: 'group' as const, groupId: CHAT };
    const members = [{ ...member, kind: 'agent' as const, avatar: 'data:image/png;base64,YQ==' }];
    const input = { text: 'Notes', chat: 'untrusted-chat' };
    const reply = await answerBoundPage(appSurfaceBindingForTests(PAGE)!, true, 'dispatch', input, vi.fn(), { chat, members });
    expect(reply).toEqual(ok({ cancelled: true }));
    expect(hooks.send).toHaveBeenCalledExactlyOnceWith(APP, input, expect.objectContaining({
      chat: { id: CHAT, name: 'On screen', members }, conversation: { chat: TOPIC, files: CHAT },
    }), expect.anything());
  });

  it('reads members for a newer App as the agent working its page when the effect is used', async () => {
    hooks.apiVersion = 27;
    hooks.capabilities.add('agents:control');
    await bind(AGENT_PAGE, { conversation: TOPIC, operator: { kind: 'agent', id: `user:${AGENT}` } });
    expect(await call(AGENT_PAGE, 'getContext')).toMatchObject({ ok: true });
    expect(hooks.members).not.toHaveBeenCalled();
    const args = { text: 'Notes', to: { agent: `user:${AGENT}` } };
    hooks.send.mockImplementationOnce(async (_app, _args, page) => {
      expect(await page.readMembers?.()).toEqual([member]);
      return { to: args.to, id: 'receipt' };
    });

    expect(await call(AGENT_PAGE, 'dispatch', args)).toEqual(ok({ to: args.to, id: 'receipt' }));
    expect(hooks.send).toHaveBeenCalledExactlyOnceWith(APP, args, {
      chat: { id: CHAT, name: 'Notes', members: [] },
      session: null, conversation: { chat: TOPIC, files: CHAT }, folders: [],
      as: AGENT, readMembers: expect.any(Function),
    }, expect.objectContaining({ from: SESSION }));
    expect(hooks.members).toHaveBeenCalledExactlyOnceWith(CHAT, { asAgent: AGENT });
  });

  it('refuses a page an agent works by capability first, then for a draft into a binding of the person', async () => {
    await bind(AGENT_PAGE, { operator: { kind: 'agent', id: `user:${AGENT}` } });
    const draft = { text: 'Notes', draft: true, to: { binding: 'notes' } };
    expect(await call(AGENT_PAGE, 'dispatch', draft, true)).toMatchObject({ ok: false, code: 'denied' });

    hooks.capabilities.add('chat:draft');
    expect(await call(AGENT_PAGE, 'dispatch', draft, true)).toMatchObject({ ok: false, code: 'denied', message: expect.stringContaining('binding is the person') });
    expect(await call(AGENT_PAGE, 'dispatch', { text: 'Notes', to: { binding: 'notes' } })).toMatchObject({
      ok: false, code: 'denied', message: expect.stringContaining('binding is the person'),
    });
    expect(hooks.send).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
  });

  it('opens the destination session before composing and surfaces an open failure', async () => {
    await bind();
    const args = { text: 'Notes', draft: true, to: { agent: `user:${AGENT}` } };
    hooks.send.mockImplementation(async (_app, _args, _page, effects) => {
      await effects.draftInSession({ id: SESSION, projectId: 'project-a' }, 'Notes\n');
      return { to: args.to };
    });
    hooks.link.mockResolvedValueOnce({ kind: 'failed', reason: 'no-session', name: 'Notebook', detail: 'Archived' });

    expect(await call(PAGE, 'dispatch', args, true)).toEqual({
      ok: false, code: 'failed', message: 'The session did not open: no-session (Archived)',
    });
    expect(deliver).not.toHaveBeenCalled();
    expect(await call(PAGE, 'dispatch', args, true)).toEqual(ok({ to: args.to }));
    expect(hooks.link).toHaveBeenLastCalledWith({ kind: 'session', sessionId: SESSION, projectId: 'project-a' });
    expect(deliver).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ embedderId: WINDOW }),
      { kind: 'compose', sessionId: SESSION, text: 'Notes\n' },
    );
    expect(hooks.link.mock.invocationCallOrder[1]).toBeLessThan(deliver.mock.invocationCallOrder[0]);
  });

  it('puts a chat draft in the window that drew the calling page', async () => {
    await bind();
    const detail = { chatId: CHAT, text: 'Notes' };
    hooks.send.mockImplementationOnce(async (_app, _args, _page, effects) => {
      await effects.draftInChat(detail);
      return { to: { chat: CHAT } };
    });

    expect(await call(PAGE, 'dispatch', { text: 'Notes', to: { chat: CHAT }, draft: true }, true)).toEqual(ok({ to: { chat: CHAT } }));
    expect(deliver).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ embedderId: WINDOW }),
      { kind: 'compose', detail },
    );
  });
});

describe('extension host method routing', () => {
  it('delivers the task shortcut to the task bound at the time of the click', async () => {
    hooks.capabilities.add('agents:tools');
    await bind(PAGE, { workspace: sessionWorkspace(SESSION) });
    expect(await call(PAGE, 'taskMessage', { intent: 'pause' }, true)).toEqual(ok());
    expect(deliver).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sessionId: SESSION, embedderId: WINDOW }),
      { kind: 'taskMessage', text: 'Please pause.' },
    );
    hooks.enabled = false;
    expect(await call(PAGE, 'taskMessage', { intent: 'continue' }, true)).toMatchObject({ ok: false });
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it('opens the calling program’s task pages and checks the grant after finding the project', async () => {
    hooks.capabilities.add('agents:tools');
    const signal = new AbortController().signal;
    const caller = { ...program, callingSession: SESSION, signal };
    hooks.sessionProject.mockResolvedValueOnce('notes-project');
    hooks.openSessionAppPages.mockResolvedValueOnce(['notes']);
    expect(await answerCall(caller, 'showTaskPages', {})).toEqual(ok(['notes']));
    expect(hooks.sessionProject).toHaveBeenCalledExactlyOnceWith(SESSION);
    expect(hooks.openSessionAppPages).toHaveBeenCalledExactlyOnceWith({ projectId: 'notes-project', sessionId: SESSION }, APP);

    hooks.sessionProject.mockImplementationOnce(async () => {
      hooks.enabled = false;
      return 'notes-project';
    });
    expect(await answerCall(caller, 'showTaskPages', {})).toMatchObject({ ok: false });
    expect(hooks.openSessionAppPages).toHaveBeenCalledTimes(1);
  });

  it('updates the bound window’s tab state and only displays errors there', async () => {
    await bind();
    await bind(AGENT_PAGE);
    deliver.mockClear();
    expect(await call(PAGE, 'setTabTitle', { title: '  Meeting notes  ' })).toEqual(ok());
    expect(await call(PAGE, 'setTabBadge', { badge: '123456789' })).toEqual(ok());
    expect(await call(PAGE, 'setTabDirty', { tabId: 'notes', dirty: true })).toEqual(ok());
    expect(await call(PAGE, 'setTabDirty', { tabId: 'notes', dirty: 'yes' })).toMatchObject({ ok: false });
    expect(await call(PAGE, 'reportError', { level: 'hint', message: 'Optional field' })).toEqual(ok());
    expect(await call(PAGE, 'reportError', { message: 'Cannot load notes' })).toEqual(ok());
    expect(await call(AGENT_PAGE, 'setTabTitle', { title: 'No window' })).toEqual(ok());
    expect(await call(PAGE, 'ready')).toEqual(ok());
    expect(deliver.mock.calls.map(([, action]) => action)).toEqual([
      { kind: 'setTabTitle', title: 'Meeting notes' },
      { kind: 'setTabBadge', badge: '12345678' },
      { kind: 'setTabDirty', tabId: 'notes', dirty: true, webContentsId: PAGE },
      { kind: 'reportError', message: 'Cannot load notes' },
    ]);
  });

  it.each([
    ['bindingsGet', 'chat:unread', hooks.bindings.get],
    ['bindingsList', 'chat:files', hooks.bindings.list],
    ['bindingsRead', 'chat:files', hooks.bindings.read],
    ['bindingsSchedules', 'chat:schedules', hooks.bindings.schedules],
    ['bindingsScheduleControl', 'chat:schedules:control', hooks.bindings.control],
  ] as const)('%s forwards the App identity and arguments', async (method, capability, handler) => {
    hooks.capabilities.add(capability);
    await bind();
    const args = { name: 'notes' };
    const receipt = { method };
    handler.mockResolvedValueOnce(receipt);
    expect(await call(PAGE, method, args, true)).toEqual(ok(receipt));
    expect(handler).toHaveBeenCalledExactlyOnceWith(APP, args);
  });

  it('delivers schedule changes only through the calling page’s active watch', async () => {
    hooks.capabilities.add('chat:schedules');
    await bind();
    const stop = vi.fn();
    hooks.bindings.watch.mockImplementationOnce(async (_app, _binding, hear) => {
      hear();
      return stop;
    });
    const args = { name: 'notes' };
    expect(await call(PAGE, 'bindingsSchedulesWatch', args)).toEqual(ok());
    expect(await call(PAGE, 'bindingsSchedulesWatch', args)).toEqual(ok());
    expect(hooks.bindings.watch).toHaveBeenCalledExactlyOnceWith(APP, args, expect.any(Function), expect.any(Function));
    expect(contents.get(PAGE)!.send).toHaveBeenCalledWith(expect.any(String), { type: 'schedulesChanged', binding: 'notes' });
    expect(await call(PAGE, 'bindingsSchedulesWatch', { ...args, on: false })).toEqual(ok());
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('passes credential requests to the vault with the page’s App identity', async () => {
    await bind();
    await bind(AGENT_PAGE, { operator: { kind: 'agent', id: `user:${AGENT}` } });
    const args = { name: 'workspace' };
    hooks.credentials.request.mockResolvedValueOnce(null).mockResolvedValueOnce(true);
    hooks.credentials.choose.mockResolvedValueOnce('notes-vault');
    expect(await call(PAGE, 'credentialsRead', args)).toEqual(ok(null));
    expect(await call(PAGE, 'credentialsWrite', args, true)).toEqual(ok(true));
    expect(hooks.credentials.request.mock.calls).toEqual([[APP, args, false], [APP, args, true]]);
    expect(await call(PAGE, 'credentialsChoose', args, true)).toEqual(ok('notes-vault'));
    expect(hooks.credentials.choose).toHaveBeenCalledExactlyOnceWith(APP, 'Notebook', args, expect.objectContaining({ embedderId: WINDOW }));
    expect(await call(AGENT_PAGE, 'credentialsRead', args)).toMatchObject({ ok: false, code: 'unavailable' });
    expect(await call(AGENT_PAGE, 'credentialsChoose', args, true)).toMatchObject({ ok: false, code: 'unavailable' });
    expect(hooks.credentials.request).toHaveBeenCalledTimes(2);
    expect(hooks.credentials.choose).toHaveBeenCalledTimes(1);
  });

  it('reads an agent card by id only with the reach that lists every computer', async () => {
    await bind();
    for (const narrow of ['agents:read', 'agents:read:all'] as const) {
      hooks.capabilities.clear();
      hooks.capabilities.add(narrow);
      expect(await call(PAGE, 'agentCard', { agentId: `user:${AGENT}` })).toMatchObject({ ok: false, code: 'denied' });
    }
  });

  it('opens the host’s list of computers at the element, and tells the App only the picked one', async () => {
    const { setPickedDevices } = await import('./app-bridge');
    await bind();
    await bind(AGENT_PAGE, { operator: { kind: 'agent', id: `user:${AGENT}` } });
    const box = { x: 10, y: 20, width: 90, height: 28, viewport: 400 };
    expect(await call(PAGE, 'chooseDevice', box)).toMatchObject({ ok: false });
    expect(await call(PAGE, 'chooseDevice', { ...box, viewport: 0 }, true)).toMatchObject({ ok: false, code: 'invalid' });
    expect(await call(AGENT_PAGE, 'chooseDevice', box, true)).toMatchObject({ ok: false, code: 'unavailable' });
    expect(await call(PAGE, 'chooseAgent')).toMatchObject({ ok: false });
    expect(await call(AGENT_PAGE, 'chooseAgent', {}, true)).toMatchObject({ ok: false, code: 'unavailable' });
    expect(hooks.inWindow).not.toHaveBeenCalled();
    // The App is the page's, whatever the page says; the window's answer (its list) never reaches the page.
    hooks.inWindow.mockResolvedValueOnce(['every', 'computer']);
    expect(await call(PAGE, 'chooseDevice', { ...box, extensionId: 'another-app' }, true)).toEqual(ok());
    expect(hooks.inWindow).toHaveBeenCalledExactlyOnceWith(WINDOW, 'extensions.chooseDevice', { ...box, extensionId: APP, webContentsId: PAGE });

    expect(await call(PAGE, 'getContext')).not.toHaveProperty('value.device');
    const device = { id: 'device:studio', name: 'Studio', online: true };
    setPickedDevices({ [APP]: device, 'another-app': { ...device, name: 'Not this App’s' } });
    expect(await call(PAGE, 'getContext')).toMatchObject({ ok: true, value: { device } });
    expect(await call(AGENT_PAGE, 'getContext')).not.toHaveProperty('value.device');
    const { send } = contents.get(PAGE)!;
    const told = () => send.mock.calls.filter(([, event]) => (event as { type?: string }).type === 'context').length;
    const before = told();
    setPickedDevices({ [APP]: { ...device } });
    expect(told()).toBe(before);
    setPickedDevices({ [APP]: { ...device, online: false } });
    await vi.waitFor(() => expect(told()).toBe(before + 1));
    // Each newly picked computer is asked for the App once; going offline is no new pick.
    await vi.waitFor(() => expect(hooks.appPicked.mock.calls).toEqual([[APP, { device: 'studio' }], ['another-app', { device: 'studio' }]]));
    setPickedDevices({});
    expect(await call(PAGE, 'getContext')).not.toHaveProperty('value.device');
  });

  it('opens the list on the computer an element holds, and answers the one picked there (own)', async () => {
    await bind();
    const box = { x: 10, y: 20, width: 90, height: 28, viewport: 400 };
    const here = '22222222-2222-4222-8222-222222222222', studio = '11111111-1111-4111-8111-111111111111';
    const card = (id = here) => ({ id: `device:${id}`, name: id === here ? 'Air' : 'Studio', online: true, thisComputer: id === here });
    hooks.deviceCard.mockImplementation(async (id?: string) => card(id));
    const asked = () => (hooks.inWindow.mock.calls.at(-1)![2] as { own?: boolean; value?: string });
    hooks.inWindow.mockResolvedValueOnce(studio);
    expect(await call(PAGE, 'chooseDevice', { ...box, own: true }, true)).toEqual(ok(card(studio)));
    expect(asked()).toMatchObject({ own: true, value: '' });
    // This computer is the list's `local`, both ways.
    hooks.inWindow.mockResolvedValueOnce('local');
    expect(await call(PAGE, 'chooseDevice', { ...box, own: true, value: `device:${studio}` }, true)).toEqual(ok(card()));
    expect(asked()).toMatchObject({ value: studio });
    hooks.inWindow.mockResolvedValueOnce(null);
    expect(await call(PAGE, 'chooseDevice', { ...box, own: true, value: `device:${here}` }, true)).toEqual(ok());
    expect(asked()).toMatchObject({ value: 'local' });
    expect(await call(PAGE, 'deviceCard', { device: `device:${studio}` })).toEqual(ok(card(studio)));
    expect(await call(PAGE, 'deviceCard', { device: 'studio' })).toMatchObject({ ok: false, code: 'invalid' });
  });

  it('picks a member of the named chat in gugu’s sheet, with chat:read', async () => {
    const members = [{ id: `user:${AGENT}`, name: 'Kip', kind: 'agent' }];
    hooks.members.mockResolvedValue(members);
    hooks.surfaceChat.mockResolvedValue({ id: CHAT, name: 'Duty', kind: 'group' });
    await bind();
    await bind(AGENT_PAGE, { operator: { kind: 'agent', id: `user:${AGENT}` } });
    expect(await call(PAGE, 'chooseMember', { chat: CHAT }, true)).toMatchObject({ ok: false, code: 'denied' });
    hooks.capabilities.add('chat:read');
    expect(await call(PAGE, 'chooseMember', { chat: CHAT })).toMatchObject({ ok: false });
    expect(await call(AGENT_PAGE, 'chooseMember', { chat: CHAT }, true)).toMatchObject({ ok: false, code: 'unavailable' });
    expect(hooks.pick).not.toHaveBeenCalled();
    hooks.pick.mockResolvedValueOnce({ to: { chat: CHAT, member: `user:${AGENT}` }, visible: false, text: '' });
    expect(await call(PAGE, 'chooseMember', { chat: CHAT }, true)).toEqual(ok(members[0]));
    expect(hooks.pick).toHaveBeenCalledExactlyOnceWith(WINDOW, expect.objectContaining({ pick: 'member', offers: ['agent-in-chat', 'person-in-chat'], chat: { id: CHAT, name: 'Duty', members } }));
    hooks.pick.mockResolvedValueOnce(null);
    expect(await call(PAGE, 'chooseMember', { chat: CHAT }, true)).toEqual(ok(null));
  });

  it('runs only a script the person approved in the host’s sheet, to the character', async () => {
    hooks.capabilities.add('scripts:run:all-machines');
    await bind();
    await bind(AGENT_PAGE, { operator: { kind: 'agent', id: `user:${AGENT}` } });
    const find = { name: 'Find', script: 'printf "rule\\t%s\\n" "$HOME/AGENTS.md"\n' };
    const count = { name: 'Count', script: 'wc -c\n' };
    const ran = { code: 0, stdout: 'rule\t/home/me/AGENTS.md\n', stderr: '', ended: 'exit' };
    hooks.runScript.mockResolvedValue(ran);
    // Nothing runs before their yes, and neither a page without their click nor an agent working a page can give it.
    expect(await call(PAGE, 'runScript', { script: find.script })).toMatchObject({ ok: false, code: 'denied' });
    expect(await call(PAGE, 'approveScripts', { scripts: [find] })).toMatchObject({ ok: false });
    expect(await call(AGENT_PAGE, 'approveScripts', { scripts: [find] }, true)).toMatchObject({ ok: false, code: 'unavailable' });
    for (const scripts of [[], [{ name: ' ', script: 'x' }], [{ name: 'Big', script: 'x'.repeat(64 * 1024 + 1) }], Array.from({ length: 17 }, () => find)]) {
      expect(await call(PAGE, 'approveScripts', { scripts }, true)).toMatchObject({ ok: false, code: 'invalid' });
    }
    expect(hooks.inWindow).not.toHaveBeenCalled();
    // The sheet shows this App's scripts, whatever the page says; a no records nothing.
    hooks.inWindow.mockResolvedValueOnce(false);
    expect(await call(PAGE, 'approveScripts', { scripts: [{ ...find, digest: 'x' }], extensionId: 'another-app' }, true)).toEqual(ok({ approved: false }));
    expect(hooks.inWindow).toHaveBeenCalledExactlyOnceWith(WINDOW, 'extensions.approveScripts', { extensionId: APP, scripts: [find] });
    expect(await call(PAGE, 'runScript', { script: find.script })).toMatchObject({ ok: false, code: 'denied' });
    // A yes makes runnable exactly the texts it showed: not one character more, not a script it did not show.
    hooks.inWindow.mockResolvedValueOnce(true);
    expect(await call(PAGE, 'approveScripts', { scripts: [find] }, true)).toEqual(ok({ approved: true }));
    expect(await call(PAGE, 'runScript', { script: find.script })).toEqual(ok(ran));
    expect(hooks.runScript).toHaveBeenLastCalledWith(null, find.script);
    expect(await call(PAGE, 'runScript', { script: find.script, on: 'ssh:studio' })).toEqual(ok(ran));
    expect(hooks.runScript).toHaveBeenLastCalledWith('ssh:studio', find.script);
    for (const script of [`${find.script} `, find.script.trimEnd(), count.script, 5]) {
      expect(await call(PAGE, 'runScript', { script })).toMatchObject({ ok: false, code: 'denied' });
    }
    expect(await call(PAGE, 'runScript', { script: find.script, on: 5 })).toMatchObject({ ok: false, code: 'invalid' });
    expect(hooks.runScript).toHaveBeenCalledTimes(2);
    // One yes for several: each of them, and still nothing else.
    hooks.inWindow.mockResolvedValueOnce(true);
    expect(await call(PAGE, 'approveScripts', { scripts: [count, { name: 'Other', script: 'date\n' }] }, true)).toEqual(ok({ approved: true }));
    expect(await call(PAGE, 'runScript', { script: count.script })).toEqual(ok(ran));
    expect(await call(PAGE, 'runScript', { script: 'date\n' })).toEqual(ok(ran));
    expect(await call(PAGE, 'runScript', { script: 'date' })).toMatchObject({ ok: false, code: 'denied' });
    // Without the capability there is neither.
    hooks.capabilities.clear();
    expect(await call(PAGE, 'runScript', { script: find.script })).toMatchObject({ ok: false });
    expect(await call(PAGE, 'approveScripts', { scripts: [find] }, true)).toMatchObject({ ok: false });
    expect(hooks.runScript).toHaveBeenCalledTimes(4);
  });

  it('keeps the host picker’s chosen agent on the corresponding cloud write', async () => {
    await bind();
    const words = { title: 'Notes', subject: 'Choose an agent', body: 'For this workspace', action: 'Choose', search: 'Search', empty: 'No agents' };
    const args = { ...words, write: { name: 'setNotesAgent', args: { workspace: 'notes' }, agent: 'author' } };
    hooks.pick.mockResolvedValueOnce({ to: { agent: `user:${AGENT}` }, visible: false, text: '' });
    hooks.cloudWrite.mockResolvedValueOnce('saved');
    expect(await call(PAGE, 'pickAgent', args, true)).toEqual(ok({ agent: `user:${AGENT}`, written: 'saved' }));
    expect(hooks.pick).toHaveBeenCalledExactlyOnceWith(WINDOW, expect.objectContaining({ offers: ['my-agent'], pick: words }));
    expect(hooks.cloudWrite).toHaveBeenCalledExactlyOnceWith({ id: APP, origin: 'market' }, 'setNotesAgent', { workspace: 'notes', author: AGENT });
    // The pick is the person's: a page an agent works opens no sheet and writes nothing.
    await bind(AGENT_PAGE, { conversation: TOPIC, resourceChat: CHAT, operator: { kind: 'agent', id: `user:${AGENT}` } });
    expect(await call(AGENT_PAGE, 'pickAgent', args, true)).toMatchObject({ ok: false, code: 'unavailable' });
    expect(hooks.pick).toHaveBeenCalledOnce();
    expect(hooks.cloudWrite).toHaveBeenCalledOnce();
  });

  it('reads chat members as the page’s App agent', async () => {
    hooks.capabilities.add('chat:read');
    await bind(AGENT_PAGE, { conversation: TOPIC, resourceChat: CHAT, operator: { kind: 'agent', id: `user:${AGENT}` } });
    hooks.members.mockClear();
    expect(await call(AGENT_PAGE, 'chatsMembers', { chat: CHAT })).toEqual(ok({ members: [member] }));
    expect(hooks.members).toHaveBeenCalledExactlyOnceWith(CHAT, { asAgent: AGENT });
  });

  it('keeps history cursors and the visible agent set intact across the bridge', async () => {
    hooks.capabilities.add('agents:history');
    const visibleAgents = new Set([`user:${AGENT}`]);
    hooks.agents.visible.mockResolvedValue(visibleAgents);
    hooks.agents.readHistory.mockResolvedValueOnce({ messages: [] });
    const args = { agentId: `user:${AGENT}`, before: 0 };
    expect(await answerCall(program, 'readAgentHistory', args)).toEqual(ok({ messages: [] }));
    expect(hooks.agents.visible).toHaveBeenCalledExactlyOnceWith({ scope: 'own', extensionId: APP });
    expect(hooks.agents.readHistory).toHaveBeenCalledExactlyOnceWith({ ...args, visibleAgents });
    expect(await answerCall(program, 'readAgentHistory', { ...args, before: '0' })).toMatchObject({ ok: false, code: 'invalid' });
    expect(hooks.agents.readHistory).toHaveBeenCalledTimes(1);
    // `:all-machines` and an agent not here: its own computer reads it.
    hooks.reach = 'all-machines';
    hooks.agents.readElsewhere.mockResolvedValueOnce({ messages: [], nextCursor: null });
    expect(await answerCall(program, 'readAgentHistory', { agentId: 'user:elsewhere' })).toEqual(ok({ messages: [], nextCursor: null }));
    expect(hooks.agents.readElsewhere).toHaveBeenCalledExactlyOnceWith({ app: { extensionId: APP, extensionName: 'Notebook' }, agentId: 'user:elsewhere' });
    expect(hooks.agents.readHistory).toHaveBeenCalledTimes(1);
  });

  it('answers a bound desktop page in the account, retaining permissions and delegating native operations', async () => {
    await bind();
    const page = appSurfaceBindingForTests(PAGE)!;
    const ask = (method: string) => answerBoundPage(page, false, method, {}, vi.fn());
    expect(await ask('listAgents')).toMatchObject({ ok: false, code: 'denied' });
    expect(hooks.agents.list).not.toHaveBeenCalled();
    hooks.capabilities.add('agents:read');
    const agents = [{ agentId: 'local-agent', deviceId: null }];
    hooks.agents.list.mockResolvedValue({ agents, unreached: [] });
    expect(await ask('listAgents')).toEqual(ok(agents));
    expect(await ask('getContext')).toMatchObject({ ok: false, code: 'denied' });
    hooks.enabled = false;
    expect(await ask('getContext')).toMatchObject({ ok: false, code: 'denied' });
  });

  it('returns agent rows or the observation report requested by the caller', async () => {
    hooks.capabilities.add('agents:read');
    const agents = [{ agentId: `user:${AGENT}`, deviceId: null }];
    const unreached = [{ deviceId: 'other', why: 'unavailable' }];
    hooks.agents.list.mockResolvedValue({ agents, unreached });
    expect(await answerCall(program, 'listAgents', {})).toEqual(ok(agents));
    expect(await answerCall(program, 'listAgents', { report: true })).toMatchObject(ok({
      agents: [{ ...agents[0], statusFrom: 'this_machine' }], unreached,
    }));
    expect(hooks.agents.list).toHaveBeenCalledWith({ scope: 'own', extensionId: APP });
  });

  it('hands a stop to the local agent service only for a visible local agent', async () => {
    hooks.capabilities.add('agents:control');
    const caller = { ...program, callingSession: SESSION };
    const agentId = `user:${AGENT}`;
    const visibleAgents = new Set([agentId]);
    hooks.agents.visible.mockResolvedValue(visibleAgents);
    expect(await answerCall(caller, 'stopAgent', { agentId })).toEqual(ok());
    expect(hooks.agents.stop).toHaveBeenCalledExactlyOnceWith({ agentId, visibleAgents, bySession: undefined });
    hooks.reach = 'all-machines';
    expect(await answerCall(caller, 'stopAgent', { agentId: 'remote-agent' })).toMatchObject({ ok: false });
    expect(hooks.agents.stop).toHaveBeenCalledTimes(1);
  });

  it('refuses a working-copy menu without read access and keeps App actions for a missing file', async () => {
    const workspace = sessionWorkspace(SESSION);
    await bind(PAGE, { workspace });
    const menu = { x: 10, y: 20, items: [{ id: 'apply', label: 'Apply' }], fileRow: true, file: { workspace, id: 'notes.md' } };
    expect(await call(PAGE, 'showContextMenu', menu, true)).toMatchObject({ ok: false, code: 'denied' });
    expect(hooks.contextMenu).not.toHaveBeenCalled();

    hooks.capabilities.add('files:read');
    hooks.localRootOf.mockRejectedValue(new AppFileError('not-found', 'Working copy removed'));
    hooks.contextMenu.mockResolvedValueOnce('apply');
    expect(await call(PAGE, 'showContextMenu', menu, true)).toEqual(ok('apply'));
    expect(hooks.contextMenu).toHaveBeenCalledExactlyOnceWith(PAGE, expect.objectContaining({ items: menu.items }), expect.objectContaining({ local: null }));
  });

  it('forwards notifications, typed links and App menu actions at their host boundaries', async () => {
    hooks.capabilities.add('notifications');
    await bind();
    const request = { title: 'Notes ready' };
    hooks.notify.mockResolvedValueOnce({ shown: true });
    expect(await answerCall(program, 'notify', request)).toEqual(ok({ shown: true }));
    expect(hooks.notify).toHaveBeenCalledExactlyOnceWith({ extensionId: APP, request }, expect.any(Function));
    hooks.linkTo.mockResolvedValueOnce('https://example.test/chat');
    expect(await call(PAGE, 'linkTo', { kind: 'chat', chat: CHAT, external: true })).toEqual(ok('https://example.test/chat'));
    expect(hooks.linkTo).toHaveBeenCalledExactlyOnceWith({ kind: 'chat', chatId: CHAT }, true);
    const menu = { x: 10, y: 20, items: [{ id: 'apply', label: 'Apply' }] };
    hooks.contextMenu.mockResolvedValueOnce('apply');
    expect(await call(PAGE, 'showContextMenu', menu, true)).toEqual(ok('apply'));
    expect(hooks.contextMenu).toHaveBeenCalledExactlyOnceWith(PAGE, menu);
  });

  it.each([
    ['appSurfacePost', { message: { selected: 3 } }, hooks.surfaces.post, [{ selected: 3 }]],
    ['taskPageMount', { id: 'task-page' }, hooks.sessionAppPages.mount, [{ id: 'task-page' }]],
    ['taskPageUnmount', { id: 'task-page' }, hooks.sessionAppPages.unmount, ['task-page']],
  ] as const)('%s passes the bound page and the corresponding arguments', async (method, args, handler, forwarded) => {
    hooks.capabilities.add('agents:tools');
    await bind();
    const receipt = { method };
    handler.mockReturnValueOnce(receipt);
    expect(await call(PAGE, method, args)).toEqual(ok(receipt));
    expect(handler).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'page', pageId: PAGE, extensionId: APP }), ...forwarded);
  });

  it.each([
    ['appSurfaceOpen', { screen: 'primary' }, hooks.surfaces.open, [{ screen: 'primary' }]],
    ['appSurfaceUpdate', { id: 'surface', update: { width: 200 } }, hooks.surfaces.update, ['surface', { width: 200 }]],
    ['appSurfaceClose', { id: 'surface' }, hooks.surfaces.release, ['surface']],
    ['taskPageAcquire', { session: 'notes' }, hooks.sessionAppPages.acquire, [{ session: 'notes' }]],
    ['taskPageSend', { id: 'task-page', text: 'Notes' }, hooks.sessionAppPages.send, [{ id: 'task-page', text: 'Notes' }]],
    ['taskPageMaintain', { id: 'task-page' }, hooks.sessionAppPages.maintain, [{ id: 'task-page' }]],
    ['taskPagePresentation', { id: 'task-page' }, hooks.sessionAppPages.presentation, [{ id: 'task-page' }]],
    ['taskPageFilePayloads', { id: 'task-page' }, hooks.sessionAppPages.filePayloads, [{ id: 'task-page' }]],
    ['taskPageRelease', { id: 'task-page' }, hooks.sessionAppPages.release, ['task-page', false]],
    ['taskPageRelease', { id: 'task-page', close: true }, hooks.sessionAppPages.release, ['task-page', true]],
  ] as const)('%s forwards the exact program caller and action arguments', async (method, args, handler, forwarded) => {
    hooks.capabilities.add('agents:tools');
    const receipt = { method };
    handler.mockReturnValueOnce(receipt);
    expect(await answerCall(program, method, args)).toEqual(ok(receipt));
    expect(handler).toHaveBeenCalledExactlyOnceWith(program, ...forwarded);
  });

  it('passes screen selection arguments without a surface binding', async () => {
    hooks.capabilities.add('agents:tools');
    const args = { screen: 'primary' };
    const screen = { width: 1200, height: 800 };
    hooks.screens.mockReturnValueOnce(screen);
    expect(await answerCall(program, 'appSurfaceScreen', args)).toEqual(ok(screen));
    expect(hooks.screens).toHaveBeenCalledExactlyOnceWith(args);
  });

  it('reads a machine verb locally when there is no explicit device', async () => {
    hooks.capabilities.add('agents:history:all');
    const args = { limit: 10 };
    const value = { sessions: [] };
    hooks.localMachine.sessionsIndex.mockResolvedValueOnce(value);
    expect(await answerCall(program, 'sessionsIndex', args)).toEqual(ok(value));
    expect(hooks.localMachine.sessionsIndex).toHaveBeenCalledExactlyOnceWith(APP, args, {});
    expect(hooks.remoteMachine).not.toHaveBeenCalled();
  });

  it('routes a web URL inside the calling task unless the page requests the system browser', async () => {
    await bind(PAGE, { workspace: sessionWorkspace(SESSION) });
    const url = 'https://example.test/notes';
    expect(await call(PAGE, 'openBrowserTab', { url })).toEqual(ok());
    expect(deliver).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ embedderId: WINDOW }), { kind: 'openBrowserTab', url });
    expect(hooks.shell).not.toHaveBeenCalled();
    expect(await call(PAGE, 'openBrowserTab', { url, external: true })).toEqual(ok());
    expect(hooks.shell).toHaveBeenCalledExactlyOnceWith(url);
    expect(await call(PAGE, 'openBrowserTab', { url: 'mailto:notes@example.test' })).toEqual({
      ok: false, code: 'failed', message: 'Only http(s) URLs can be opened',
    });
    expect(hooks.shell).toHaveBeenCalledTimes(1);
  });

  it('returns the host navigation result and refuses deltas other than one step', async () => {
    await bind();
    deliver.mockResolvedValueOnce({ navigated: true }).mockResolvedValueOnce({ navigated: false });
    expect(await call(PAGE, 'navigationGo', { delta: -1 })).toEqual(ok(true));
    expect(await call(PAGE, 'navigationGo', { delta: 1 })).toEqual(ok(false));
    expect(await call(PAGE, 'navigationGo', { delta: 2 })).toMatchObject({ ok: false, code: 'invalid' });
    expect(await call(PAGE, 'navigationClaimBack')).toEqual(ok(false));
    expect(deliver.mock.calls.map(([, action]) => action)).toEqual([
      { kind: 'navigateTab', delta: -1 },
      { kind: 'navigateTab', delta: 1 },
    ]);
  });

  it('counts only live views of the broadcasting App and reports an absent background', async () => {
    await bind();
    await bind(AGENT_PAGE);
    await bind(OTHER_PAGE);
    contents.get(AGENT_PAGE)!.isDestroyed.mockReturnValue(true);
    const message = { version: 3 };
    expect(await call(BACKGROUND, 'broadcastToViews', { message })).toEqual(ok({ delivered: 1 }));
    expect(contents.get(PAGE)!.send).toHaveBeenCalledWith(expect.any(String), { type: 'from-background', message });
    expect(contents.get(AGENT_PAGE)!.send).not.toHaveBeenCalled();
    expect(contents.get(OTHER_PAGE)!.send).not.toHaveBeenCalled();
    expect(await call(PAGE, 'sendToBackground', { message })).toEqual(ok());
    expect(contents.get(BACKGROUND)!.send).toHaveBeenCalledWith(expect.any(String), {
      type: 'from-view', message, from: expect.objectContaining({ tabId: 'notes' }),
    });
    hooks.background = false;
    expect(await call(PAGE, 'sendToBackground', { message })).toEqual({
      ok: false, code: 'failed', message: 'This App has no background instance',
    });
  });

  it.each([['messagesHistory', hooks.history], ['messagesSearch', hooks.search]] as const)(
    '%s reads with the calling agent stamped by the program host',
    async (method, handler) => {
      hooks.capabilities.add('chat:read');
      const args = { chat: CHAT, query: 'notes' };
      const caller = { ...program, callingAgent: AGENT, filePage: () => ({ ...filePage(), boundChat: CHAT, asAgent: AGENT }) };
      const value = { messages: [] };
      handler.mockResolvedValueOnce(value);
      expect(await answerCall(caller, method, args)).toEqual(ok(value));
      expect(handler).toHaveBeenCalledExactlyOnceWith(args, { asAgent: AGENT });
    },
  );

  it('uses the program agent for chat lists and denies calls with no agent identity', async () => {
    hooks.capabilities.add('chat:read');
    const chats = [{ id: CHAT, name: 'Notes' }];
    hooks.chatList.mockResolvedValueOnce(chats);
    expect(await answerCall({ ...program, callingAgent: AGENT }, 'chatsList', {})).toEqual(ok({ chats }));
    expect(hooks.chatList).toHaveBeenCalledExactlyOnceWith({ asAgent: AGENT });
    expect(await answerCall({ ...program, callingAgent: null }, 'chatsList', {})).toMatchObject({ ok: false, code: 'denied' });
    expect(hooks.chatList).toHaveBeenCalledTimes(1);
  });

  it.each(['promptsList', 'promptsSave', 'promptsDelete'] as const)('%s keeps the method, payload and App identity', async (method) => {
    hooks.capabilities.add('prompts');
    const args = { id: 'prompt-a', text: 'Notes' };
    const value = { method };
    hooks.prompts.mockResolvedValueOnce(value);
    expect(await answerCall(program, method, args)).toEqual(ok(value));
    expect(hooks.prompts).toHaveBeenCalledExactlyOnceWith(method, args, APP);
  });
});

describe('App host verbs with shared handlers', () => {
  it('sends an explicit machine only the verb arguments and returns that machine’s result', async () => {
    hooks.capabilities.add('agents:history:all');
    hooks.remoteMachine.mockResolvedValueOnce({ there: true, value: { sessions: ['remote'] } });
    const deviceId = '00000000-0000-4000-8000-000000000004';
    expect(await answerCall(program, 'sessionsIndex', { device: `device:${deviceId}`, limit: 10 }))
      .toEqual(ok({ sessions: ['remote'] }));
    expect(hooks.remoteMachine).toHaveBeenCalledExactlyOnceWith(
      { extensionId: APP, manifest: { name: 'Notebook', apiVersion: 26 } }, { deviceId }, 'sessionsIndex', { limit: 10 }, false,
    );
    expect(hooks.localMachine.sessionsIndex).not.toHaveBeenCalled();
  });

  it('dispatches cloud reads and both write callers with the host’s App identity', async () => {
    await bind();
    const app = { id: APP, origin: 'market' };
    hooks.cloudRead.mockResolvedValueOnce(['first']);
    hooks.cloudWrite.mockResolvedValueOnce('saved').mockResolvedValueOnce('program-saved');
    expect(await call(PAGE, 'cloudRead', { name: 'notes' })).toEqual(ok(['first']));
    expect(await call(PAGE, 'cloudWrite', { name: 'notes', args: { title: 'Meeting' } }, true)).toEqual(ok('saved'));
    expect(await answerCall(program, 'cloudProgramWrite', { name: 'notes', args: { title: 'Summary' } })).toEqual(ok('program-saved'));
    expect(hooks.cloudRead).toHaveBeenCalledExactlyOnceWith(app, 'notes', {});
    expect(hooks.cloudWrite.mock.calls).toEqual([
      [app, 'notes', { title: 'Meeting' }],
      [app, 'notes', { title: 'Summary' }],
    ]);
  });

  it('subscribes once per page and stops the same cloud subscription on request', async () => {
    await bind();
    const stop = vi.fn();
    hooks.cloudWatch.mockReturnValueOnce(stop);
    const args = { topic: 'notes', event: 'changed' };
    expect(await call(PAGE, 'cloudSubscribe', args)).toEqual(ok());
    expect(await call(PAGE, 'cloudSubscribe', args)).toEqual(ok());
    expect(hooks.cloudWatch).toHaveBeenCalledExactlyOnceWith({ id: APP, origin: 'market' }, 'notes', 'changed', expect.any(Function));
    hooks.cloudWatch.mock.calls[0][3]({ id: 'note-a' });
    expect(contents.get(PAGE)!.send).toHaveBeenCalledWith(expect.any(String), { type: 'cloudHeard', ...args, heard: { id: 'note-a' } });
    expect(await call(PAGE, 'cloudUnsubscribe', args)).toEqual(ok());
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('writes clipboard text only after a gesture', async () => {
    await bind();
    expect(await call(PAGE, 'clipboardWriteText', { text: 'Notes' })).toMatchObject({ ok: false, code: 'denied' });
    expect(hooks.clipboard).not.toHaveBeenCalled();
    expect(await call(PAGE, 'clipboardWriteText', { text: 'Notes' }, true)).toEqual(ok());
    expect(hooks.clipboard).toHaveBeenCalledExactlyOnceWith('Notes');
  });
});

describe('extension file verb routing', () => {
  it.each([
    ['filesClose', hooks.files.closeAppFile],
    ['filesList', hooks.files.listAppFiles],
    ['filesRead', hooks.files.readAppFile],
    ['filesExists', hooks.files.appFileExists],
    ['filesDraft', hooks.files.appFileDraft],
    ['filesWriteText', hooks.files.writeAppFileText],
    ['filesSearch', hooks.files.searchAppFiles],
    ['filesRecent', hooks.files.recentAppFiles],
    ['filesCreate', hooks.files.createAppFile],
    ['filesViewPreferences', hooks.files.appFileViewPreferences],
    ['filesRemove', hooks.files.removeAppFile],
    ['filesRename', hooks.files.renameAppFile],
    ['filesKeep', hooks.files.keepAppFile],
    ['filesMkdir', hooks.files.makeAppFolder],
    ['filesMove', hooks.files.moveAppFile],
    ['filesWriteChunk', hooks.files.writeAppFileChunk],
    ['filesReveal', hooks.files.revealAppFile],
    ['filesOpenIn', hooks.files.openAppFileIn],
    ['filesOpenInApps', hooks.files.appOpenInApps],
    ['filesDownloadStop', hooks.files.stopAppFileDownload],
    ['filesReplace', hooks.files.replaceAppFile],
    ['filesCanDelete', hooks.files.appFilesCanDelete],
    ['filesCopy', hooks.files.copyAppFile],
  ] as const)('%s reaches its own file operation with the bound file page', async (method, handler) => {
    hooks.capabilities.add('files:read');
    hooks.capabilities.add('files:write');
    await bind(PAGE, { conversation: TOPIC, resourceChat: CHAT });
    const args = { place: { chat: CHAT }, ref: { chat: CHAT, id: 'notes-file' } };
    const response = { method };
    handler.mockResolvedValueOnce(response);
    expect(await call(PAGE, method, args, true)).toEqual(ok(response));
    expect(handler).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ extensionId: APP, pageId: PAGE, boundChat: CHAT }), args);
  });

  it('relays progress from file reads and saves back to the same page', async () => {
    await bind();
    const args = { ref: { chat: CHAT, id: 'notes-file' } };
    hooks.files.readAppFileText.mockImplementationOnce(async (_page, _args, progress) => {
      progress('read', 2, 3);
      return 'Notes';
    });
    hooks.files.downloadAppFile.mockImplementationOnce(async (_page, _args, owner, progress) => {
      expect(owner).toBe(contents.get(WINDOW));
      progress('save', 3, 3);
      return true;
    });
    contents.set(WINDOW, makeContents(WINDOW, APP));

    expect(await call(PAGE, 'filesReadText', args)).toEqual(ok('Notes'));
    expect(await call(PAGE, 'filesDownload', args, true)).toEqual(ok(true));
    expect(contents.get(PAGE)!.send.mock.calls.map(([, event]) => event)).toEqual([
      { type: 'downloadProgress', transferId: 'read', done: 2, total: 3 },
      { type: 'downloadProgress', transferId: 'save', done: 3, total: 3 },
    ]);
  });

  it('carries upload folder and retention through and skips an empty picker result', async () => {
    hooks.capabilities.add('files:write');
    await bind();
    contents.set(WINDOW, makeContents(WINDOW, APP));
    const place = { chat: CHAT };
    const files = [{ name: 'notes.txt', text: 'Notes' }];
    const source = ['source-message'];
    const receipt = [{ id: 'uploaded' }];
    hooks.files.uploadAppFiles.mockResolvedValueOnce(receipt);
    expect(await call(PAGE, 'filesUpload', { place, files, folder: 'Meeting', keep: true, sourceMessageIds: source })).toEqual(ok(receipt));
    expect(hooks.files.uploadAppFiles).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pageId: PAGE }), place, files, source, 'Meeting', true, undefined);
    hooks.files.pickFilesToUpload.mockResolvedValueOnce([]);
    expect(await call(PAGE, 'filesUpload', { place, pick: true }, true)).toEqual(ok([]));
    expect(hooks.files.pickFilesToUpload).toHaveBeenCalledExactlyOnceWith(contents.get(WINDOW));
    expect(hooks.files.uploadAppFiles).toHaveBeenCalledTimes(1);
  });

  it('asks the rendering window to forward files or navigate to a message', async () => {
    await bind();
    const args = { chat: CHAT, id: 'source-message' };
    const target = { chatId: CHAT, messageId: 'source-message' };
    const forward = { files: [{ id: 'notes-file' }] };
    hooks.files.forwardTargets.mockResolvedValueOnce(forward);
    hooks.files.messageToShow.mockResolvedValueOnce(target);
    expect(await call(PAGE, 'filesForward', args, true)).toEqual(ok());
    expect(await call(PAGE, 'showMessage', args, true)).toEqual(ok());
    expect(deliver.mock.calls.map(([, action]) => action)).toEqual([
      { kind: 'forwardFiles', detail: forward },
      { kind: 'showMessage', detail: target },
    ]);
  });

  it('routes folder opens and chat links to the calling page’s window', async () => {
    await bind(PAGE, { conversation: TOPIC, resourceChat: CHAT, workspace: sessionWorkspace(SESSION) });
    const ref = { chat: CHAT, id: 'notes-file' };
    expect(await call(PAGE, 'filesOpenWith', { ref: { folder: 'Meeting' } }, true)).toEqual(ok());
    expect(await call(PAGE, 'filesOpenWith', { ref, intent: 'newTab', viewState: { line: 6 } }, true)).toEqual(ok());
    expect(hooks.files.mayOpen).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pageId: PAGE }), ref.id);
    expect(hooks.files.openWithTarget).not.toHaveBeenCalled();
    expect(deliver.mock.calls.map(([, action]) => action)).toEqual([
      { kind: 'openSessionFolder', folder: 'Meeting' },
      { kind: 'openChatFile', chatId: CHAT, itemId: ref.id, intent: 'newTab', viewState: { line: 6 } },
    ]);
  });

  it('uses the chosen opener for a chat file and the task action for a working-copy file', async () => {
    await bind(PAGE, { conversation: TOPIC, resourceChat: CHAT, workspace: sessionWorkspace(SESSION) });
    const chatRef = { chat: CHAT, id: 'notes-file' };
    const sessionRef = { workspace: sessionWorkspace(SESSION), name: 'notes.txt' };
    const chatFile = { chatId: CHAT, itemId: chatRef.id, typedName: 'notes.txt' };
    const sessionFile = { sessionId: SESSION, path: '/notes/notes.txt' };
    const choice = { candidates: [] };
    hooks.files.openWithTarget
      .mockResolvedValueOnce({ kind: 'chat', target: chatFile })
      .mockResolvedValueOnce({ kind: 'session', target: sessionFile })
      .mockResolvedValueOnce({ kind: 'peek', target: sessionFile })
      .mockResolvedValueOnce({ kind: 'session', target: sessionFile });
    hooks.files.openerChoice.mockReturnValueOnce(choice);
    expect(await call(PAGE, 'filesOpenWith', { ref: chatRef, ask: true }, true)).toEqual(ok());
    expect(hooks.files.openerChoice).toHaveBeenCalledExactlyOnceWith('notes.txt', true);
    expect(await call(PAGE, 'filesOpenWith', { ref: sessionRef }, true)).toEqual(ok());
    expect(await call(PAGE, 'filesOpenWith', { ref: sessionRef, peek: true }, true)).toEqual(ok());
    expect(await call(PAGE, 'filesOpenWith', { ref: sessionRef, tab: 'notes' }, true)).toMatchObject({ ok: false, code: 'invalid' });
    expect(deliver.mock.calls.map(([, action]) => action)).toEqual([
      { kind: 'openWith', detail: { ...chatFile, choice, intent: 'navigate' } },
      { kind: 'openSessionFile', ...sessionFile, intent: 'navigate' },
      { kind: 'peek', target: sessionFile },
    ]);
  });

  it('starts and removes a chat file watch using the caller’s subscription id', async () => {
    hooks.capabilities.add('files:read');
    await bind(PAGE, { resourceChat: CHAT });
    const args = { watchId: 'notes-watch', place: { chat: CHAT, folder: 'Meeting' } };
    expect(await call(PAGE, 'filesWatch', { place: args.place })).toMatchObject({ ok: false, code: 'invalid' });
    expect(await call(PAGE, 'filesWatch', args)).toEqual(ok());
    expect(await call(PAGE, 'filesWatch', args)).toMatchObject({ ok: false, code: 'invalid' });
    expect(await call(PAGE, 'filesWatch', { ...args, on: false })).toEqual(ok());
    expect(await call(PAGE, 'filesWatch', args)).toEqual(ok());
  });
});

describe('read-only App card preview IPC', () => {
  it('serializes the fixed partition, refuses a dirty start and preserves a failing draw over cleanup failure', async () => {
    hooks.preview.fixture = true;
    const timeline: string[] = [];
    const original = new Error('synthetic render failure');
    const cleanup = new Error('synthetic cleanup failure in /Users/PreviewFixture/cache');
    const dirty = new Error('synthetic pre-clean failure');
    const clearStorageData = vi.fn(async () => { timeline.push('clear'); });
    clearStorageData.mockRejectedValueOnce(dirty).mockImplementationOnce(async () => { timeline.push('clear'); }).mockRejectedValueOnce(cleanup);
    const isolated = {
      clearStorageData, clearCache: vi.fn(async () => {}),
      setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(),
      protocol: { isProtocolHandled: () => false, handle: vi.fn(), unhandle: vi.fn() },
      webRequest: { onBeforeRequest: vi.fn() }, on: vi.fn(), removeListener: vi.fn(),
    };
    const makeWindow = (label: string, loadURL: () => Promise<void>) => {
      let destroyed = false;
      return {
        webContents: { setWindowOpenHandler: vi.fn(), on: vi.fn() },
        isDestroyed: () => destroyed,
        destroy: () => { destroyed = true; timeline.push(`destroy ${label}`); },
        loadURL,
      };
    };
    const opening = Promise.withResolvers<void>();
    const loading = Promise.withResolvers<void>();
    hooks.preview.partition.mockReturnValue(isolated);
    hooks.preview.window.mockReset()
      .mockImplementationOnce(() => makeWindow('first', () => { timeline.push('first'); opening.resolve(); return loading.promise; }))
      .mockImplementationOnce(() => makeWindow('second', async () => { timeline.push('second'); }));
    const draw = () => renderAppCardPreview(
      { card: { app: APP, view: 'card' }, width: 320, appearance: 'dark' },
      AGENT, '#141414', new AbortController().signal, vi.fn(),
    );
    await expect(draw()).rejects.toBe(dirty);
    expect(hooks.preview.window).not.toHaveBeenCalled();
    const first = draw();
    const checkedFirst = expect(first).rejects.toBe(original);
    const second = draw();
    await opening.promise;
    expect(timeline).toEqual(['clear', 'first']);
    loading.reject(original);
    await checkedFirst;
    expect(log.warn).toHaveBeenCalledWith('App card preview partition cleanup failed', {
      error: 'Error: synthetic cleanup failure in /Users/[REDACTED_USER]/cache',
    });
    await expect(second).resolves.toMatchObject({ width: 320, height: 120 });
    expect(timeline).toEqual(['clear', 'first', 'destroy first', 'clear', 'second', 'destroy second', 'clear']);
    expect(hooks.preview.partition.mock.calls.map(([key]) => key)).toEqual(Array(3).fill('app-card-preview'));
  });

  it('uses the preview theme at first paint and scopes every explicit group file read as its agent', async () => {
    const sender = Object.assign(contents.get(PAGE)!, { mainFrame: {}, isDestroyed: () => false });
    const itemId = '00000000-0000-4000-8000-000000000013';
    const checkScope = vi.fn(async () => ({ chatId: CHAT, itemId }));
    bindAppCardPreview(sender as unknown as Electron.WebContents, {
      agentId: AGENT, id: 'preview', data: {}, themeMode: 'dark',
      read: { app: 'notes', signal: new AbortController().signal, checkScope },
    });
    const event: ThemeRequest = { sender };
    themeHandlers.get(EXTENSION_THEME_CHANNEL)!(event);
    const invoke = (method: string, args?: Record<string, unknown>) =>
      handlers.get(EXTENSION_BRIDGE_CHANNEL)!({ sender, senderFrame: sender.mainFrame }, { method, args });
    const ref = { chat: CHAT, id: itemId, updatedAt: '2026-12-01T00:00:00Z' };
    expect(await invoke('filesRead', { ref: { workspace: 'self', id: itemId } })).toMatchObject({ ok: false, code: 'denied' });
    expect(await invoke('filesRead', { ref: { id: itemId } })).toMatchObject({ ok: false, code: 'denied' });
    expect(checkScope).not.toHaveBeenCalled();
    const data = new Uint8Array([1, 2]);
    hooks.files.readAppFile.mockResolvedValueOnce({ size: 2, offset: 0, data });
    expect(await invoke('filesRead', { ref, offset: 0, length: 2 })).toEqual(ok({ size: 2, offset: 0, data }));
    expect(hooks.files.readAppFile).toHaveBeenCalledWith(expect.objectContaining({ asAgent: AGENT, extensionId: 'notes', handed: null }), { ref, offset: 0, length: 2 });
    checkScope.mockRejectedValueOnce(new Error('synthetic membership revoked'));
    expect(await invoke('filesRead', { ref, offset: 0, length: 2 })).toMatchObject({ ok: false, code: 'denied' });
    expect(checkScope.mock.calls).toEqual([[CHAT, itemId], [CHAT, itemId]]);
    expect(hooks.files.readAppFile).toHaveBeenCalledTimes(1);
    expect(await invoke('readData')).toMatchObject({ ok: false, message: expect.stringContaining('pass what the card needs in data') });
    expect(event.returnValue).toEqual({ theme: 'dark' });
  });

  it('returns only immutable card data and denies both known mutations and unknown calls before dispatch', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'card-preview-fixture-'));
    const notes = join(folder, 'existing.txt');
    const messages: string[] = [];
    try {
      await writeFile(notes, 'unchanged');
      hooks.files.createAppFile.mockImplementation(async () => writeFile(join(folder, 'new.txt'), 'created'));
      hooks.files.writeAppFileText.mockImplementation(async () => writeFile(notes, 'changed'));
      hooks.localMachine.writeData.mockImplementation(async () => writeFile(join(folder, 'viewer.json'), 'synthetic-name'));
      deliver.mockImplementation(async () => { messages.push('fixture-message'); return undefined; });
      hooks.capabilities.add('files:read');
      hooks.capabilities.add('files:write');
      const sender = Object.assign(contents.get(PAGE)!, { mainFrame: {} });
      const data = { label: 'Synthetic title' };
      bindAppCardPreview(sender as unknown as Electron.WebContents, { agentId: AGENT, id: 'preview', data, themeMode: 'dark' });
      data.label = 'not bound';
      const invoke = (method: string, args?: Record<string, unknown>, senderFrame: object = sender.mainFrame) =>
        handlers.get(EXTENSION_BRIDGE_CHANNEL)!({ sender, senderFrame }, { method, args, gesture: true });
      expect(await invoke('getContext')).toMatchObject({ ok: true, value: {
        capabilities: [], themeMode: 'dark', widget: { messageId: 'preview', data: { label: 'Synthetic title' } },
      } });
      expect(await invoke('getContext', {}, {})).toMatchObject({ ok: false, code: 'denied' });
      expect(await invoke('ready')).toEqual(ok());
      for (const [method, args] of [
        ['filesCreate', {}], ['filesWriteText', {}], ['taskMessage', { intent: 'pause' }],
        ['writeData', { name: 'viewer.json', data: 'synthetic-name' }], ['callProgram', {}], ['not-a-bridge-verb', {}],
      ] as const) expect(await invoke(method, args)).toMatchObject({ ok: false, code: 'denied', message: 'App card preview is read-only' });
      expect(hooks.files.createAppFile).not.toHaveBeenCalled();
      expect(hooks.files.writeAppFileText).not.toHaveBeenCalled();
      expect(hooks.localMachine.writeData).not.toHaveBeenCalled();
      expect(deliver).not.toHaveBeenCalled();
      expect(await readdir(folder)).toEqual(['existing.txt']);
      expect(await readFile(notes, 'utf8')).toBe('unchanged');
      expect(messages).toEqual([]);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});
