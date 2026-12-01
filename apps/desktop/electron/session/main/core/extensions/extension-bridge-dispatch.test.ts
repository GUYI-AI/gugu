import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IMPLICIT_SESSION_HOME_PROJECT_ID } from '@shared/core/projects/session-home-project';
import { sessionWorkspace } from '@shared/extensions/app-runtime-protocol';
import {
  EXTENSION_BRIDGE_CHANNEL,
  type ExtensionBridgeResponse,
} from '@shared/extensions/bridge-protocol';
import type { DispatchAsk } from '@shared/extensions/app-dispatch-core';
import type { ExtensionCapability } from '@shared/extensions/manifest';
import type { ExtensionHostAction } from '@shared/extensions/host-actions';
import type { LinkOpenOutcome } from '@shared/extensions/open-link';
import type { BridgeCaller } from './extension-bridge-types';
import type { dispatchForApp } from './extension-send';

const APP = 'notebook';
const PAGE = 7;
const CHECK_PAGE = 8;
const OTHER_PAGE = 9;
const BACKGROUND = 10;
const WINDOW = 42;
const CHAT = '00000000-0000-4000-8000-000000000001';
const TOPIC = '00000000-0000-4000-8000-000000000002';
const AGENT = '00000000-0000-4000-8000-000000000003';
const SESSION = 'session-notes';
const member = { id: AGENT, name: 'Notes agent', kind: 'agent' };
const contents = new Map<number, ReturnType<typeof makeContents>>();
const handlers = new Map<string, (event: unknown, raw: unknown) => Promise<ExtensionBridgeResponse>>();

function makeContents(id: number, extensionId: string, embedderId?: number) {
  return {
    id,
    session: { extensionId },
    hostWebContents: embedderId === undefined ? null : { id: embedderId },
    isDestroyed: vi.fn(() => false),
    isFocused: vi.fn(() => true),
    once: vi.fn(),
    on: vi.fn(),
    send: vi.fn(),
  };
}

const hooks = vi.hoisted(() => ({
  capabilities: new Set<ExtensionCapability>(),
  apiVersion: 26,
  background: true,
  shell: vi.fn(),
  clipboard: vi.fn(),
  send: vi.fn<typeof dispatchForApp>(),
  members: vi.fn(),
  pick: vi.fn(),
  link: vi.fn<() => Promise<LinkOpenOutcome>>(),
  chatList: vi.fn(),
  history: vi.fn(),
  search: vi.fn(),
  cloudRead: vi.fn(),
  cloudWrite: vi.fn(),
  cloudWatch: vi.fn(),
  prompts: vi.fn(),
  projects: vi.fn(),
  projection: { acquire: vi.fn(), answer: vi.fn(), sign: vi.fn(), release: vi.fn() },
  screens: vi.fn(),
  surfaces: { open: vi.fn(), update: vi.fn(), release: vi.fn(), post: vi.fn() },
  taskPages: {
    acquire: vi.fn(), send: vi.fn(), maintain: vi.fn(), presentation: vi.fn(),
    filePayloads: vi.fn(), release: vi.fn(), mount: vi.fn(), unmount: vi.fn(),
  },
  localMachine: { sessionsIndex: vi.fn() },
  remoteMachine: vi.fn(),
  files: {
    closeAppFile: vi.fn(), listAppFiles: vi.fn(), readAppFile: vi.fn(), appFileExists: vi.fn(),
    appFileDraft: vi.fn(), writeAppFileText: vi.fn(), searchAppFiles: vi.fn(), recentAppFiles: vi.fn(),
    createAppFile: vi.fn(), appFileViewPreferences: vi.fn(), removeAppFile: vi.fn(), renameAppFile: vi.fn(),
    keepAppFile: vi.fn(), makeAppFolder: vi.fn(), moveAppFile: vi.fn(), writeAppFileChunk: vi.fn(),
    revealAppFile: vi.fn(), openAppFileIn: vi.fn(), appOpenInApps: vi.fn(), stopAppFileDownload: vi.fn(),
    replaceAppFile: vi.fn(), appFilesCanDelete: vi.fn(), appFileVersions: vi.fn(), readAppFileVersion: vi.fn(),
    readAppFileText: vi.fn(), pickFilesToUpload: vi.fn(), uploadAppFiles: vi.fn(),
    downloadAppFile: vi.fn(), forwardTargets: vi.fn(), messageToShow: vi.fn(),
  },
}));

vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, handler: (event: unknown, raw: unknown) => Promise<ExtensionBridgeResponse>) => handlers.set(channel, handler), on: vi.fn() },
  webContents: { fromId: (id: number) => contents.get(id) ?? null },
  shell: { openExternal: hooks.shell },
  clipboard: { writeText: hooks.clipboard },
}));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock('./extension-session', () => ({
  extensionIdForSession: (session: { extensionId: string }) => session.extensionId,
  isExtensionSessionConfigured: () => true,
}));
vi.mock('./extension-background', () => ({
  extensionBackgroundWebContentsId: (id: string) => id === APP && hooks.background ? BACKGROUND : null,
}));
vi.mock('./extensions-root', () => ({
  extensionsService: () => ({
    get: () => ({ manifest: { name: 'Notebook', apiVersion: hooks.apiVersion } }),
    grantedCapabilities: () => [...hooks.capabilities],
    hasCapability: (_id: string, capability: ExtensionCapability) => hooks.capabilities.has(capability),
    origins: () => ({ [APP]: 'market' }),
  }),
}));
vi.mock('./app-files', async (load) => ({
  ...await load<typeof import('./app-files')>(),
  resourceChatOf: async () => CHAT,
  surfaceChatOf: async () => ({ id: CHAT, name: 'Notes', kind: 'group' }),
  chatMembersOf: hooks.members,
  chatsOf: hooks.chatList,
  ...hooks.files,
}));
vi.mock('./extension-send', () => ({
  dispatchForApp: hooks.send,
  messagesForApp: { history: hooks.history, search: hooks.search },
  cloudForApp: { read: hooks.cloudRead, write: hooks.cloudWrite, watch: hooks.cloudWatch },
}));
vi.mock('./extension-bridge-relay', async (load) => ({
  ...await load<typeof import('./extension-bridge-relay')>(),
  pickDispatchTarget: hooks.pick,
}));
vi.mock('./gugu-links', () => ({ openLink: hooks.link }));
vi.mock('@main/core/sessionpage/sessionpage-session-agent', () => ({
  agentIdsBySession: async () => new Map([[SESSION, `user:${AGENT}`]]),
}));
vi.mock('./extension-agent-context', () => ({ agentSessionContext: async () => null }));
vi.mock('./app-prompts', () => ({ promptsForApp: hooks.prompts }));
vi.mock('@main/core/projects/operations/getProjects', () => ({ getProjects: hooks.projects }));
vi.mock('./projection-viewer-host', async (load) => ({
  ...await load<typeof import('./projection-viewer-host')>(),
  extensionProjectionViewers: hooks.projection,
}));
vi.mock('./app-surface-host', async (load) => ({
  ...await load<typeof import('./app-surface-host')>(),
  appSurfaceScreen: hooks.screens,
  extensionAppSurfaces: hooks.surfaces,
}));
vi.mock('./task-page-host', async (load) => ({
  ...await load<typeof import('./task-page-host')>(),
  extensionTaskPages: hooks.taskPages,
}));
vi.mock('./machine-verbs', () => ({ machineVerbs: hooks.localMachine }));
vi.mock('./app-programs-elsewhere', async (load) => ({
  ...await load<typeof import('./app-programs-elsewhere')>(),
  sessionMachine: async () => null,
  callOnSessionMachine: hooks.remoteMachine,
}));

const {
  answerCall, bindExtensionSurface, checkReadingsOf, registerExtensionBridge,
  setExtensionBridgeHost, unbindExtensionSurface,
} = await import('./extension-bridge');

registerExtensionBridge();

const deliver = vi.fn<(_origin: unknown, _action: ExtensionHostAction) => Promise<{ navigated: boolean } | undefined>>();
const call = (id: number, method: string, args: Record<string, unknown> = {}, gesture = false) =>
  handlers.get(EXTENSION_BRIDGE_CHANNEL)!({ sender: contents.get(id) }, { method, args, gesture });

const filePage = () => ({ pageId: -1, extensionId: APP, handed: null });
const program: BridgeCaller = {
  extensionId: APP, kind: 'program', binding: null, pageId: -1,
  filePage, resourcePage: filePage, hear: vi.fn(),
};
const ok = (value: unknown = undefined) => ({ ok: true, value });

function bind(id = PAGE, where: Partial<Parameters<typeof bindExtensionSurface>[0]> = {}) {
  const extensionId = contents.get(id)!.session.extensionId;
  return bindExtensionSurface({ webContentsId: id, extensionId, tabId: 'notes', tabKind: `${extensionId}.main`, ...where });
}

beforeEach(() => {
  vi.resetAllMocks();
  hooks.capabilities.clear();
  hooks.apiVersion = 26;
  hooks.background = true;
  hooks.send.mockResolvedValue({ cancelled: true });
  hooks.members.mockResolvedValue([member]);
  hooks.link.mockResolvedValue({ kind: 'opened', target: { kind: 'session', sessionId: SESSION } });
  contents.set(PAGE, makeContents(PAGE, APP, WINDOW));
  contents.set(CHECK_PAGE, makeContents(CHECK_PAGE, APP));
  contents.set(OTHER_PAGE, makeContents(OTHER_PAGE, 'other-app', WINDOW));
  contents.set(BACKGROUND, makeContents(BACKGROUND, APP));
  setExtensionBridgeHost({
    deliver, selfGuguNumber: () => undefined,
    presentation: () => ({ locale: 'en', themeMode: 'light', fullscreen: false, windowFocused: true }),
  });
});

afterEach(() => {
  for (const id of [PAGE, CHECK_PAGE, OTHER_PAGE]) unbindExtensionSurface(id);
  setExtensionBridgeHost(null);
  contents.clear();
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

  it('reads members for a newer App as the agent working its page when the effect is used', async () => {
    hooks.apiVersion = 27;
    hooks.capabilities.add('agents:control');
    await bind(CHECK_PAGE, { conversation: TOPIC, operator: { kind: 'agent', id: `user:${AGENT}` } });
    expect(await call(CHECK_PAGE, 'getContext')).toMatchObject({ ok: true });
    expect(hooks.members).not.toHaveBeenCalled();
    const args = { text: 'Notes', to: { agent: `user:${AGENT}` } };
    hooks.send.mockImplementationOnce(async (_app, _args, page) => {
      expect(await page.readMembers?.()).toEqual([member]);
      return { to: args.to, id: 'receipt' };
    });

    expect(await call(CHECK_PAGE, 'dispatch', args)).toEqual(ok({ to: args.to, id: 'receipt' }));
    expect(hooks.send).toHaveBeenCalledExactlyOnceWith(APP, args, {
      chat: { id: CHAT, name: 'Notes', members: [] },
      session: null, conversation: { chat: TOPIC, files: CHAT }, folders: [],
      as: AGENT, readMembers: expect.any(Function),
    }, expect.objectContaining({ from: SESSION }));
    expect(hooks.members).toHaveBeenCalledExactlyOnceWith(CHAT, { asAgent: AGENT });
  });

  it('keeps capability refusal ahead of agent hand-back and skips delivery in both cases', async () => {
    await bind(CHECK_PAGE, { operator: { kind: 'agent', id: `user:${AGENT}` } });
    const draft = { text: 'Notes', draft: true, to: { binding: 'notes' } };
    expect(await call(CHECK_PAGE, 'dispatch', draft, true)).toMatchObject({ ok: false, code: 'denied' });
    expect(checkReadingsOf(CHECK_PAGE)).toBeNull();

    hooks.capabilities.add('chat:draft');
    expect(await call(CHECK_PAGE, 'dispatch', draft, true)).toEqual(ok({ cancelled: true }));
    expect(checkReadingsOf(CHECK_PAGE)?.shown).toEqual([{ verb: 'dispatch', detail: JSON.stringify(draft) }]);
    expect(await call(CHECK_PAGE, 'dispatch', { text: 'Notes', to: { binding: 'notes' } })).toMatchObject({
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
  it.each([
    ['projectionMediaOpen', { sourceId: 'source' }, hooks.projection.acquire, ['source']],
    ['projectionMediaAnswer', { id: 'projection', sdp: 'answer' }, hooks.projection.answer, [{ id: 'projection', sdp: 'answer' }]],
    ['projectionMediaSign', { id: 'projection', frame: 5 }, hooks.projection.sign, [{ id: 'projection', frame: 5 }]],
    ['projectionMediaClose', { id: 'projection' }, hooks.projection.release, ['projection']],
    ['appSurfacePost', { message: { selected: 3 } }, hooks.surfaces.post, [{ selected: 3 }]],
    ['taskPageMount', { id: 'task-page' }, hooks.taskPages.mount, [{ id: 'task-page' }]],
    ['taskPageUnmount', { id: 'task-page' }, hooks.taskPages.unmount, ['task-page']],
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
    ['taskPageAcquire', { task: 'notes' }, hooks.taskPages.acquire, [{ task: 'notes' }]],
    ['taskPageSend', { id: 'task-page', text: 'Notes' }, hooks.taskPages.send, [{ id: 'task-page', text: 'Notes' }]],
    ['taskPageMaintain', { id: 'task-page' }, hooks.taskPages.maintain, [{ id: 'task-page' }]],
    ['taskPagePresentation', { id: 'task-page' }, hooks.taskPages.presentation, [{ id: 'task-page' }]],
    ['taskPageFilePayloads', { id: 'task-page' }, hooks.taskPages.filePayloads, [{ id: 'task-page' }]],
    ['taskPageRelease', { id: 'task-page' }, hooks.taskPages.release, ['task-page']],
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
    await bind(CHECK_PAGE);
    await bind(OTHER_PAGE);
    contents.get(CHECK_PAGE)!.isDestroyed.mockReturnValue(true);
    const message = { version: 3 };
    expect(await call(BACKGROUND, 'broadcastToViews', { message })).toEqual(ok({ delivered: 1 }));
    expect(contents.get(PAGE)!.send).toHaveBeenCalledWith(expect.any(String), { type: 'from-background', message });
    expect(contents.get(CHECK_PAGE)!.send).not.toHaveBeenCalled();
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

  it('keeps the implicit task home out of the App’s project list', async () => {
    hooks.capabilities.add('files:read');
    hooks.projects.mockResolvedValueOnce([
      { id: IMPLICIT_SESSION_HOME_PROJECT_ID, name: 'Task home' },
      { id: 'project-a', name: 'Notebook project', extra: 'private' },
    ]);
    expect(await answerCall(program, 'projectsList', {})).toEqual(ok({
      projects: [{ id: 'project-a', name: 'Notebook project', workspace: 'project:project-a' }],
    }));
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
    ['filesVersions', hooks.files.appFileVersions],
    ['filesReadVersion', hooks.files.readAppFileVersion],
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
    expect(hooks.files.uploadAppFiles).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pageId: PAGE }), place, files, source, 'Meeting', true);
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
});
