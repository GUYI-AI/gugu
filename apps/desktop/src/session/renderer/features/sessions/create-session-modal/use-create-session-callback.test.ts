import { SessionHostReplyLost } from '@/session/shared/lib/ipc/session-host-client';
import { SessionCreationFailedError } from '../stores/session-failure';
import { JSDOM } from 'jsdom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AgentInstallProgress } from '@gugu/session-core/workspace-server';
import { agentInstallProgressChannel } from '@shared/events/appEvents';
import { LibraryHostProvider, machineLibraryHost } from '@renderer/features/library/library-host';
import { useAgentInstallationStatuses, useInstallingAgents } from '@renderer/lib/stores/use-agent-installation-statuses';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InitialSessionState } from '@renderer/features/sessions/session-config/initial-session-section';
import type { NavigateFnTyped } from '@renderer/lib/layout/navigation-provider';
import type { CreateSessionState } from './use-create-session-state';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { ComposerDraft, composerDrafts } from '../composer-drafts';

const mocks = vi.hoisted(() => ({
  leave: vi.fn(),
  createSession: vi.fn(),
  acceptCreated: vi.fn(),
  find: vi.fn(),
  setOption: vi.fn(),
  record: vi.fn(),
  drawn: vi.fn(),
  ensureAddress: vi.fn(),
  start: vi.fn(),
  localSendMessage: vi.fn(),
  holdTurnFile: vi.fn(),
  logError: vi.fn(),
  logWarn: vi.fn(),
  toast: vi.fn(),
  navigate: vi.fn(),
  onClose: vi.fn(),
  onCreated: vi.fn(),
  installAgent: vi.fn(),
  stopInstallProgress: vi.fn(),
  listenInstallProgress: vi.fn(),
  viewKind: vi.fn(),
  selectionKey: vi.fn(),
  selectionSet: vi.fn(),
  selectionRefresh: vi.fn(),
  groupSettings: vi.fn((): unknown => undefined),
  groupRoster: vi.fn((): unknown => undefined),
}));
vi.mock('@/components/chat/useGroupChatSettings', () => ({ groupSettings: { peekValue: mocks.groupSettings } }));
vi.mock('@/hooks/useRoomCollab', () => ({ groupRoster: { peekValue: mocks.groupRoster } }));

vi.mock('@renderer/features/sessions/stores/session-selectors', () => ({
  getSessionManagerStore: () => ({ createSession: mocks.createSession, acceptCreatedSession: mocks.acceptCreated }),
  getSessionPageStore: () => ({ workspaceId: 'workspace' }),
  asProvisioned: (value: unknown) => value,
  sessionViewKind: mocks.viewKind,
}));
vi.mock('@renderer/lib/ipc', () => ({
  rpc: { extensions: {} },
  events: { on: () => () => {} },
  rpcOn: () => ({ extensions: {}, sessions: { getUnarchivedSession: mocks.find, recordLiveSessionSetting: mocks.record }, sessionTimeline: { sessionStart: mocks.start, sessionSetOption: mocks.setOption }, agents: { install: mocks.installAgent } }),
  onMachineEvent: (_device: string, _channel: unknown, listener: unknown) => {
    if (_channel !== agentInstallProgressChannel) return () => {};
    mocks.listenInstallProgress(listener);
    return mocks.stopInstallProgress;
  },
}));
vi.mock('@/lib/outbox/kinds/sessionInput', () => ({ enqueueSessionInput: mocks.localSendMessage, holdTurnFile: mocks.holdTurnFile, queuedSessionInputs: () => [], sessionInputOutboxAvailable: () => true }));
vi.mock('@renderer/lib/stores/use-agents', () => ({
  useAgents: () => ({ state: 'value', value: [{ id: 'codex', name: 'Codex', reading: 'not-detected' }], stale: false, error: null }),
}));
vi.mock('@renderer/localization/use-session-messages', () => ({
  useSessionMessages: () => ({ translate: (key: string, params?: Record<string, unknown>) => `${key} ${Object.values(params ?? {}).join(' ')}`.trim() }),
}));
vi.mock('@renderer/lib/shell-port', () => ({ shellPort: () => ({ ensureAgentAddress: mocks.ensureAddress }) }));
vi.mock('@renderer/features/sessions/acp/acp-chat-resource-manager', () => ({ findAcpChatStore: () => ({ chatState: { session: { setPendingPrompt: mocks.drawn } } }) }));
vi.mock('../leave-session-view', () => ({ leaveSessionView: mocks.leave }));
// Asking about the sandbox rule opens the account's database: nothing to ask here.
vi.mock('@/lib/groups/inviteConfirm', () => ({ confirmNewAgent: async () => ({ confirmed: false }) }));
vi.mock('@/lib/sessionPublication', async original => ({ ...(await original<object>()), getRendererSession: () => ({ user: { id: 'owner' } }) }));
vi.mock('@renderer/utils/logger', () => ({ log: { error: mocks.logError, warn: mocks.logWarn } }));
vi.mock('@renderer/lib/hooks/use-toast', () => ({ toast: mocks.toast }));
vi.mock('@renderer/features/sessions/session-config/platform-model-catalog', () => ({
  sessionPlatformSelection: { key: mocks.selectionKey, set: mocks.selectionSet, refresh: mocks.selectionRefresh },
}));

const { useCreateSessionCallback } = await import('./use-create-session-callback');
const { useRemoteInstallBeforeCreate } = await import('../remote-install-before-create');

type HookResult = ReturnType<typeof useCreateSessionCallback>;
let latest: HookResult | undefined;

const sessionState = {
  isValid: true,
  linkedType: null,
  linkedIssue: null,
  linkedPR: null,
  sessionName: { effectiveSessionName: 'one-task' },
  workspaceConfig: { resolvedConfig: { version: '2' } },
} as unknown as CreateSessionState;

const initialSession = {
  provider: 'codex',
  providerError: null,
  sessionpage: {
    'acp': { identity: 'addressable', messageTransport: 'router' },
    'tui': { identity: 'none', messageTransport: 'local-session' },
  },
  promptCapability: undefined,
  prompt: 'make one task',
  mentionContext: undefined,
  // 替身要说真话:真 composer(useInitialSessionState)**一定**解析出一个档,所以这一格照它写 ——
  // buildInitialSession 不在替身背后替它做决定(#5597 的病根)。
  permissionMode: 'full-access',
  model: null,
  effort: null,
  platformModel: null,
  sessionView: 'general',
  setSessionView: () => {},
  sessionViewOffered: true,
  sessionViewLock: null,
  attachments: [],
  attachmentEditSeq: 0,
  placeAttachments: async () => [],
  pendingAttachmentFiles: () => [],
  dropAttachment: () => {},
  rememberStartedConfiguration: vi.fn(async () => {}),
  setPrompt: vi.fn(),
} as unknown as InitialSessionState;

function ProbeBody({
  agentName, savePicture,
  birthChatId,
  agentCardChatId,
  remoteInstall = false,
  birthFolder,
  prompt,
  projectId = 'project-1',
  onConfirmedCreationFailure, onHostLost,
}: {
  savePicture?: Parameters<typeof useCreateSessionCallback>[0]['savePicture']
  agentName?: string
  projectId?: string
  prompt?: string
  onConfirmedCreationFailure?: (retry: () => void) => void
  onHostLost?: Parameters<typeof useCreateSessionCallback>[0]['onHostLost']
  birthFolder?: { deviceId: string; path: string }
  birthChatId?: string
  agentCardChatId?: string
  remoteInstall?: boolean
}) {
  const { beforeCreate, note } = useRemoteInstallBeforeCreate(remoteInstall ? { deviceId: 'remote-1', label: 'Remote' } : null, initialSession.provider);
  latest = useCreateSessionCallback({
    agentName, savePicture,
    selectedProjectId: projectId,
    state: sessionState,
    initialSession: prompt === undefined ? initialSession : { ...initialSession, prompt },
    onConfirmedCreationFailure, onHostLost,
    navigate: mocks.navigate as unknown as NavigateFnTyped,
    onClose: mocks.onClose,
    onCreated: mocks.onCreated,
    birthChatId,
    birthFolder,
    agentCardChatId,
    beforeCreate,
  });
  return note;
}

const folderFile = { itemId: '83f78a54-dd2e-464e-a3f2-63830653f64c', name: 'brief.txt' };
const fileLine = '[brief.txt](gugu-file://83f78a54-dd2e-464e-a3f2-63830653f64c)';
function attachFirstFile() {
  const ref = folderFile;
  const chip = { id: 'file', name: ref.name, kind: 'file' as const };
  initialSession.promptCapability = { kind: 'none', startupDelivery: 'startup-prompt' };
  initialSession.attachments = [chip];
  initialSession.placeAttachments = vi.fn(async () => [ref]);
  initialSession.pendingAttachmentFiles = () => [{ id: chip.id, file: new File(['abc'], ref.name) }];
  initialSession.dropAttachment = vi.fn();
  return { ref, chip };
}
/** The folder a first turn's held files go into as it is sent (`holdTurnFile`). */
function heldFor(): unknown {
  return mocks.holdTurnFile.mock.calls.at(-1)?.[1];
}
/** The chat a card's placement was asked to put the files in. */
async function placedIn(): Promise<unknown> {
  const to = vi.mocked(initialSession.placeAttachments).mock.calls.at(-1)?.[0];
  return to ? to() : undefined;
}

describe('useCreateSessionCallback ordinary messaging', () => {
  let dom: JSDOM;
  let root: Root;
  let testQuery: QueryClient;
  let shared: ReturnType<typeof useAgentInstallationStatuses>;
  let remotePending: ReadonlySet<string>;

  function OtherInstallSurface() {
    shared = useAgentInstallationStatuses();
    remotePending = useInstallingAgents();
    return null;
  }

  function Probe(props: Parameters<typeof ProbeBody>[0]) {
    const host = machineLibraryHost(props.remoteInstall ? {
      deviceId: 'remote-1', deviceLabel: 'Remote', online: true, lastSeenAt: null,
    } : null);
    return React.createElement(QueryClientProvider, { client: testQuery },
      React.createElement(LibraryHostProvider, { value: host },
        React.createElement(ProbeBody, props), props.remoteInstall && React.createElement(OtherInstallSurface)));
  }

  async function renderRemote() {
    await act(async () => root.render(React.createElement(Probe, { remoteInstall: true })));
  }

  async function settleInstallEvents() {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  }

  function waitingInstall() {
    let finish!: (value: unknown) => void;
    mocks.installAgent.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    return (value: unknown) => finish(value);
  }

  beforeEach(async () => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.createSession.mockImplementation(async (_params: unknown, options?: { onOptimistic?: () => void }) => { options?.onOptimistic?.(); });
    mocks.localSendMessage.mockResolvedValue({ id: 'local-id' });
    mocks.holdTurnFile.mockReturnValue(folderFile);
    mocks.start.mockResolvedValue({ ok: true });
    mocks.find.mockResolvedValue([]);
    mocks.record.mockResolvedValue(undefined);
    mocks.viewKind.mockReturnValue('ready');
    mocks.installAgent.mockResolvedValue({ success: true });
    initialSession.attachments = [];
    initialSession.placeAttachments = async () => [];
    initialSession.pendingAttachmentFiles = () => [];
    initialSession.dropAttachment = () => {};
    initialSession.prompt = 'make one task';
    initialSession.mentionContext = undefined;
    // ⚠️ 这个替身是模块级共享对象:改过档位的用例不复位,后面每一条都继承它 ——
    //    而那读起来像「产品把档改了」。复位回替身抬头的那一档。
    initialSession.permissionMode = 'full-access';
    initialSession.autoApprove = true;
    initialSession.sessionView = 'general';
    initialSession.promptCapability = undefined;
    initialSession.sessionpage = {
      'acp': { identity: 'addressable', messageTransport: 'router' },
      'tui': { identity: 'none', messageTransport: 'local-session' },
    };
    vi.mocked(initialSession.setPrompt).mockImplementation((update) => {
      initialSession.prompt = typeof update === 'function'
        ? update(initialSession.prompt)
        : update;
    });

    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>');
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('HTMLElement', dom.window.HTMLElement);
    root = createRoot(dom.window.document.getElementById('root') as HTMLDivElement);
    testQuery = new QueryClient();
    await act(async () => root.render(React.createElement(Probe)));
  });

  afterEach(() => {
    act(() => root.unmount());
    testQuery.clear();
    machineRegistry.forgetMachine('remote-host');
    vi.unstubAllGlobals();
    dom.window.close();
  });

  it('requires a first turn in terminal mode even when the agent has a name', async () => {
    initialSession.sessionView = 'code';
    await act(async () => root.render(React.createElement(Probe, { prompt: '  ', agentName: '小序' })));
    expect(latest!.canCreate).toBe(false);
    await act(async () => latest!.handleCreateSession());
    expect(mocks.createSession).not.toHaveBeenCalled();
    await act(async () => root.render(React.createElement(Probe, { prompt: '开始', agentName: '小序' })));
    expect(latest!.canCreate).toBe(true);
  });

  it('creates an idle group member without inventing a message or starting a task', async () => {
    await act(async () => root.render(React.createElement(Probe, { prompt: '  ', agentName: '小序', birthChatId: 'group', agentCardChatId: 'group' })));
    expect(latest!.canCreate).toBe(true);
    await act(async () => latest!.handleCreateSession());
    const input = mocks.createSession.mock.calls[0][0];
    expect(input.birthGroup.asTask).toBe(false);
    expect(input.sessionConfig.initialSession).toMatchObject({ title: '小序', origin: { kind: 'resident' } });
    expect(input.sessionConfig.initialSession.initialQueue).toBeUndefined();
    expect(input.sessionConfig.initialSession.initialPrompt).toBeUndefined();
    expect(mocks.localSendMessage).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
    expect(mocks.onCreated).toHaveBeenCalledOnce();
  });

  it('saves the selected picture on the standalone agent that was created without a task', async () => {
    const savePicture = vi.fn(async () => {});
    await act(async () => root.render(React.createElement(Probe, { agentName: '小序', prompt: '', savePicture })));
    await act(async () => latest!.handleCreateSession());
    const initial = mocks.createSession.mock.calls[0][0].sessionConfig.initialSession;
    expect(initial.origin).toEqual({ kind: 'resident' });
    expect(savePicture).toHaveBeenCalledWith({ projectId: 'project-1', sessionId: initial.id });
    expect(mocks.localSendMessage).not.toHaveBeenCalled();
    expect(mocks.navigate).toHaveBeenCalledWith('session', { projectId: 'project-1', sessionId: initial.id });
  });

  it('keeps the chosen name separate from a real first turn', async () => {
    await act(async () => root.render(React.createElement(Probe, { agentName: '小序', prompt: '整理资料' })));
    await act(async () => latest!.handleCreateSession());
    expect(mocks.createSession.mock.calls[0][0].sessionConfig.initialSession).toMatchObject({
      title: '小序', origin: { kind: 'create', firstUtterance: '整理资料' },
    });
  });

  it('still requires content for dispatch without an identity editor', async () => {
    await act(async () => root.render(React.createElement(Probe, { prompt: '' })));
    expect(latest!.canCreate).toBe(false);
  });

  it('publishes a remote composer install to the other surface on that machine', async () => {
    const finish = waitingInstall();
    await renderRemote();
    await act(async () => latest!.handleCreateSession());
    await settleInstallEvents();
    const visible = remotePending.has('codex');
    expect(mocks.createSession).not.toHaveBeenCalled();
    await act(async () => finish({ success: true }));
    expect(visible).toBe(true);
    expect(mocks.createSession).toHaveBeenCalledOnce();
  });

  it('shows the shared progress and waits for that install without a second request', async () => {
    const finish = waitingInstall();
    await renderRemote();
    let other!: ReturnType<typeof shared.installAsync>;
    await act(async () => { other = shared.installAsync({ id: 'codex' }); });
    await settleInstallEvents();
    const event: AgentInstallProgress = { providerId: 'codex', phase: 'downloading', bytesDone: 10, bytesTotal: 40, elapsedMs: 800 };
    await act(async () => { for (const [listen] of mocks.listenInstallProgress.mock.calls) listen(event); });
    const progress = dom.window.document.querySelector('progress')?.value;
    await act(async () => latest!.handleCreateSession());
    const startedEarly = mocks.createSession.mock.calls.length;
    await act(async () => { finish({ success: true }); await other; });
    expect(progress).toBeCloseTo(0.25);
    expect(startedEarly).toBe(0);
    expect(mocks.installAgent).toHaveBeenCalledOnce();
    expect(mocks.createSession).toHaveBeenCalledOnce();
  });

  it('a failure from the pending shared install leaves its reason and never creates', async () => {
    const finish = waitingInstall();
    await renderRemote();
    let other!: ReturnType<typeof shared.installAsync>;
    await act(async () => { other = shared.installAsync({ id: 'codex' }); });
    await act(async () => latest!.handleCreateSession());
    await act(async () => { finish({ success: false, error: { type: 'unsupported-host', message: 'Fixture installer unavailable' } }); await other; });
    expect(mocks.installAgent).toHaveBeenCalledOnce();
    expect(mocks.createSession).not.toHaveBeenCalled();
    expect(latest?.deliveryError).toMatchObject({ kind: 'raw', detail: expect.stringContaining('agentsPage.errUnsupportedHost') });
    expect(initialSession.prompt).toBe('make one task');
  });

  it.each([
    [{ type: 'no-install-command', id: 'codex' }, 'agentsPage.errNoInstallCommand codex'],
    [{ type: 'unsupported-host', message: 'No installer here' }, 'agentsPage.errUnsupportedHost'],
    [{ type: 'command-failed', message: 'Managed installation failed.', cause: 'Failed to install http:gugu-codex@1: Permission denied (os error 13)', output: `ERROR Failed to install http:gugu-codex@1: Permission denied (os error 13)\n${'extra diagnostic output\n'.repeat(500)}`, stage: 'install' }, 'agentsPage.errCommandFailed'],
  ] as const)('a failed remote install leaves its reason in deliveryError without creating or clearing the draft: %j', async (error, reason) => {
    const chips = [{ id: 'kept-chip' }] as never;
    initialSession.attachments = chips;
    mocks.installAgent.mockResolvedValue({ success: false, error });
    await act(async () => root.render(React.createElement(Probe, { remoteInstall: true })));
    act(() => latest?.handleCreateSession());
    await act(async () => {});
    expect(mocks.installAgent).toHaveBeenCalledExactlyOnceWith('codex', undefined, undefined);
    expect(mocks.createSession).not.toHaveBeenCalled();
    expect(latest?.deliveryError).toMatchObject({ kind: 'raw', detail: expect.stringContaining(reason) });
    if (typeof error === 'object' && 'output' in error) {
      expect(latest?.deliveryError).not.toMatchObject({ detail: expect.stringContaining('Failed at stage: install') });
      expect(latest?.deliveryError).not.toMatchObject({ detail: expect.stringContaining('extra diagnostic output') });
      expect(mocks.logError).toHaveBeenCalledWith('remote agent installation failed', {
        providerId: 'codex', diagnostic: expect.stringContaining(error.output.trim()),
      });
    }
    expect(initialSession.prompt).toBe('make one task');
    expect(initialSession.attachments).toBe(chips);
    expect(mocks.onClose).not.toHaveBeenCalled();
  });

  it.each([undefined, null, {}, { success: 'true' }, { success: false }])('an invalid remote install result blocks creation and says so: %j', async (result) => {
    mocks.installAgent.mockResolvedValue(result);
    await act(async () => root.render(React.createElement(Probe, { remoteInstall: true })));
    act(() => latest?.handleCreateSession());
    await act(async () => {});
    expect(mocks.createSession).not.toHaveBeenCalled();
    expect(latest?.deliveryError).toMatchObject({ kind: 'raw', detail: expect.stringContaining('Invalid agents.install result') });
    expect(initialSession.prompt).toBe('make one task');
  });

  it('keeps the original machine when routing changes before a delayed creation error returns', async () => {
    const machine = vi.spyOn(machineRegistry, 'machineOf').mockReturnValue('original-machine');
    try {
      await act(async () => root.render(React.createElement(Probe)));
      let reject!: (error: Error) => void;
      mocks.createSession.mockImplementation(() => new Promise((_resolve, fail) => { reject = fail; }));
      await act(async () => latest!.handleCreateSession());
      machine.mockReturnValue('new-machine');
      await act(async () => { reject(new Error('local Codex app-server exited (code=1 signal=null)')); await Promise.resolve(); });
      expect(latest!.deliveryError).toMatchObject({ target: { machineId: 'original-machine', leg: 'acp' } });
    } finally { machine.mockRestore(); }
  });

  it('a refused creation is sent once per press, and the same words can be sent again', async () => {
    const detail = 'This folder is in use by another project.';
    mocks.createSession.mockRejectedValue(new SessionCreationFailedError('provision-failed', { kind: 'raw', detail }));
    const first = latest!.handleCreateSession;
    await act(async () => { first(); first(); });
    expect(mocks.createSession).toHaveBeenCalledTimes(1);
    expect(latest!.deliveryError).toMatchObject({ kind: 'raw', detail });
    expect(latest!.canCreate).toBe(true);
    await act(async () => { latest!.handleCreateSession(); latest!.handleCreateSession(); });
    expect(mocks.createSession).toHaveBeenCalledTimes(2);
    const [one, two] = mocks.createSession.mock.calls.map(([input]) => input.sessionConfig.initialSession.id);
    expect(two).not.toBe(one);
    expect(mocks.find).not.toHaveBeenCalled();
  });

  it('replays only the confirmed guided creation once using its original words and folder', async () => {
    const confirmed = vi.fn<(retry: () => void) => void>();
    const oldFolder = { deviceId: 'mac', path: '/original' };
    const guarded = { birthChatId: 'group', agentCardChatId: 'group', onConfirmedCreationFailure: confirmed };
    mocks.createSession.mockRejectedValueOnce(new SessionCreationFailedError('harness-unavailable', {
      kind: 'raw', detail: 'local engine unavailable',
    })).mockResolvedValueOnce(undefined);
    await act(async () => root.render(React.createElement(Probe, { ...guarded, birthFolder: oldFolder, prompt: 'original request' })));
    await act(async () => { latest!.handleCreateSession(); });
    expect(confirmed).toHaveBeenCalledOnce();
    await act(async () => root.render(React.createElement(Probe, { ...guarded, birthFolder: { ...oldFolder, path: '/other' }, prompt: 'edited draft' })));
    const replay = confirmed.mock.calls[0]![0];
    await act(async () => { replay(); replay(); });
    expect(mocks.createSession).toHaveBeenCalledTimes(2);
    const [first, second] = mocks.createSession.mock.calls.map(([input]) => input);
    expect(first.birthGroup.folder).toEqual(oldFolder);
    expect(second.birthGroup).toEqual(first.birthGroup);
    expect(JSON.stringify(second.sessionConfig)).toContain('original request');
    expect(JSON.stringify(second.sessionConfig)).not.toContain('edited draft');
  });

  it('does not offer the guided replay when delivery is uncertain', async () => {
    const confirmed = vi.fn();
    mocks.createSession.mockRejectedValueOnce(new Error('connection closed before an answer'));
    await act(async () => root.render(React.createElement(Probe, { onConfirmedCreationFailure: confirmed })));
    await act(async () => { latest!.handleCreateSession(); });
    expect(mocks.createSession).toHaveBeenCalledOnce();
    expect(confirmed).not.toHaveBeenCalled();
  });

  it.each([
    ['lost reply', new SessionHostReplyLost('localized words do not identify the reason')],
    ['unreachable', Object.assign(new Error('暂时无法连接'), { code: 'unreachable' })],
  ] as const)('waits for the exact submitted attempt without resending (%s)', async (_kind, error) => {
    initialSession.promptCapability = { kind: 'none', startupDelivery: 'startup-prompt' };
    const onHostLost = vi.fn(), onConfirmedCreationFailure = vi.fn();
    mocks.createSession.mockRejectedValueOnce(error);
    await act(async () => root.render(React.createElement(Probe, { birthChatId: 'group', agentCardChatId: 'group', onHostLost, onConfirmedCreationFailure })));
    await act(async () => latest!.handleCreateSession());
    const input = mocks.createSession.mock.calls[0]![0].sessionConfig.initialSession;
    expect(input.initialMessageId).toBeTruthy();
    expect(onHostLost).toHaveBeenCalledExactlyOnceWith({ projectId: 'project-1', sessionId: input.id, cardId: input.initialMessageId }, expect.any(Function));
    expect(onConfirmedCreationFailure).not.toHaveBeenCalled();
    expect(mocks.onCreated).not.toHaveBeenCalled();
    expect(mocks.createSession).toHaveBeenCalledOnce();
  });

  it.each(['unchanged', 'added', 'replaced'])('cleans only the recovered submission after a lost create reply (%s)', async change => {
    const key = 'lost-reply';
    const draft = composerDrafts.forKey(key);
    const submitted = { chip: { id: 'old', name: 'old.png', kind: 'image' as const, previewUrl: 'blob:old' }, file: new File(['old'], 'old.png') };
    const later = { chip: { id: 'new', name: 'new.png', kind: 'image' as const, previewUrl: 'blob:new' }, file: new File(['new'], 'new.png') };
    draft.setPrompt('first task');
    draft.setPending([submitted]);
    draft.setSessionView('code');
    draft.cardFilesIn('group').set(submitted.file, folderFile);
    const clearChoice = vi.fn();
    initialSession.draft = draft;
    initialSession.takeDraft = draft.take;
    initialSession.clearSubmittedContextChoice = clearChoice;
    initialSession.prompt = draft.prompt;
    initialSession.attachments = draft.attachments;
    initialSession.promptCapability = { kind: 'none', startupDelivery: 'startup-prompt' };
    const onHostLost = vi.fn();
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    const reply = Promise.withResolvers<void>();
    mocks.createSession.mockReturnValueOnce(reply.promise);
    try {
      await act(async () => root.render(React.createElement(Probe, { birthChatId: 'group', agentCardChatId: 'group', onHostLost })));
      await act(async () => latest!.handleCreateSession());
      expect(mocks.createSession).toHaveBeenCalledOnce();
      if (change === 'added') { draft.setPrompt('another task'); draft.setPending([later]); }
      await act(async () => reply.reject(new SessionHostReplyLost('reply lost')));
      expect(draft.prompt).toContain('first task');
      expect(draft.pending[0]?.file).toBe(submitted.file);
      expect(draft.deliveryError).not.toBeNull();
      if (change === 'added') draft.setPending(draft.pending.map(entry => ({ ...entry })));
      if (change === 'replaced') { draft.setPrompt('first task rewritten'); draft.setPending([later]); }
      const [attempt, confirm] = onHostLost.mock.calls[0]!;
      expect(attempt.sessionId).toBe(mocks.createSession.mock.calls[0]![0].sessionConfig.initialSession.id);
      await act(async () => confirm());
      expect(draft.prompt).toBe(change === 'unchanged' ? '' : change === 'added' ? 'another task' : 'first task rewritten');
      expect(draft.pending).toEqual(change === 'unchanged' ? [] : [later]);
      expect(draft.deliveryError).toBeNull();
      expect(draft.unanswered).toEqual([]);
      expect(draft.cardFilesIn('group').size).toBe(0);
      expect(draft.sessionView).toBeNull();
      expect(clearChoice).toHaveBeenCalledOnce();
      expect(revoke).not.toHaveBeenCalledWith('blob:new');
      if (change !== 'replaced') expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:old');
      expect(mocks.createSession).toHaveBeenCalledOnce();
      expect(mocks.localSendMessage).not.toHaveBeenCalled();
    } finally {
      revoke.mockRestore();
      initialSession.draft = undefined;
      initialSession.takeDraft = undefined;
      initialSession.clearSubmittedContextChoice = undefined;
      composerDrafts.discard(key);
    }
  });

  describe('a creation whose computer did not answer', () => {
    const KEY = 'unanswered';
    const created = (index: number) => mocks.createSession.mock.calls[index]![0].sessionConfig.initialSession;
    const file = (name: string) => ({ chip: { id: name, name, kind: 'file' as const }, file: new File([name], name) });
    let draft: ComposerDraft;
    const press = async (props: Parameters<typeof ProbeBody>[0] = {}) => {
      Object.assign(initialSession, { prompt: draft.prompt, attachments: draft.attachments });
      await act(async () => root.render(React.createElement(Probe, props)));
      await act(async () => latest!.handleCreateSession());
    };
    /** The host's row of the agent that try made. */
    const madeBy = (index: number) => ({ id: created(index).id, projectId: 'project-1', runtime: 'acp', permissionMode: created(index).permissionMode, firstUtterance: created(index).origin.firstUtterance });

    beforeEach(() => {
      draft = composerDrafts.forKey(KEY);
      draft.setPrompt('first task');
      Object.assign(initialSession, {
        draft, takeDraft: draft.take, promptCapability: { kind: 'none', startupDelivery: 'startup-prompt' },
        pendingAttachmentFiles: () => draft.pending.map(({ chip, file }) => ({ id: chip.id, file })),
        dropAttachment: (id: string) => draft.setPending(draft.pending.filter(({ chip }) => chip.id !== id)),
        permissionModeMap: { 'full-access': { id: 'native-full' }, 'ai-review': { id: 'native-review' } },
      });
      vi.mocked(initialSession.setPrompt).mockImplementation(update => draft.setPrompt(typeof update === 'function' ? update(draft.prompt) : update));
      mocks.createSession.mockRejectedValueOnce(new SessionHostReplyLost('reply lost'));
    });
    afterEach(() => {
      Object.assign(initialSession, { draft: undefined, takeDraft: undefined, permissionModeMap: undefined });
      composerDrafts.discard(KEY);
    });

    it('was made: the next press opens it, and its words went once', async () => {
      await press();
      expect(draft.prompt).toBe('first task');
      mocks.find.mockResolvedValue([madeBy(0)]);
      await press();
      expect(mocks.find).toHaveBeenCalledExactlyOnceWith('project-1', created(0).id);
      expect(mocks.createSession).toHaveBeenCalledOnce();
      expect(mocks.localSendMessage).not.toHaveBeenCalled();
      expect(mocks.acceptCreated).toHaveBeenCalledExactlyOnceWith(madeBy(0));
      expect(mocks.navigate).toHaveBeenLastCalledWith('session', { projectId: 'project-1', sessionId: created(0).id });
      expect(draft.prompt).toBe('');
      expect(draft.creating).toBe(false);
      expect(mocks.setOption).not.toHaveBeenCalled();
    });

    it('was not made: it is created under the same id with what is picked now', async () => {
      await press();
      initialSession.permissionMode = 'ai-review';
      await press();
      expect(created(1)).toMatchObject({ id: created(0).id, permissionMode: 'ai-review' });
      expect(draft.prompt).toBe('');
      expect(draft.unanswered).toEqual([]);
    });

    it('is made between the question and the next request: that one is opened, no other is created', async () => {
      await press();
      mocks.find.mockResolvedValueOnce([]).mockResolvedValueOnce([madeBy(0)]);
      mocks.createSession.mockRejectedValueOnce(new Error('UNIQUE constraint failed: sessions.id'));
      await press();
      expect(mocks.createSession).toHaveBeenCalledTimes(2);
      expect(mocks.navigate).toHaveBeenLastCalledWith('session', { projectId: 'project-1', sessionId: created(0).id });
      expect(draft.prompt).toBe('');
      expect(draft.deliveryError).toBeNull();
    });

    it('its folder was changed before the try that made it: that one opens, no other is made', async () => {
      await press();
      mocks.createSession.mockRejectedValueOnce(new SessionHostReplyLost('reply lost'));
      await press({ projectId: 'project-2' });
      const row = { ...madeBy(1), projectId: 'project-2' };
      mocks.find.mockReset().mockImplementation(async (projectId: string, id: string) => projectId === row.projectId && id === row.id ? [row] : []);
      await press({ projectId: 'project-2' });
      expect(mocks.createSession).toHaveBeenCalledTimes(2);
      expect(mocks.navigate).toHaveBeenLastCalledWith('session', { projectId: 'project-2', sessionId: row.id });
    });

    it('was not made and its folder is changed: another folder is another id, and every try is asked for', async () => {
      await press();
      mocks.createSession.mockRejectedValueOnce(new SessionHostReplyLost('reply lost'));
      await press({ projectId: 'project-2' });
      expect(created(1).id).not.toBe(created(0).id);
      mocks.find.mockClear();
      await press();
      expect(mocks.find.mock.calls).toEqual([['project-1', created(0).id], ['project-2', created(1).id]]);
      expect(created(2).id).toBe(created(0).id);
      expect(draft.unanswered).toEqual([]);
    });

    it('was made and archived since: another is created under an id of its own', async () => {
      await press();
      mocks.createSession.mockRejectedValueOnce(new SessionCreationFailedError('provision-failed', { kind: 'raw', detail: 'already exists' }));
      await press();
      expect(mocks.createSession).toHaveBeenCalledTimes(3);
      expect(created(1).id).toBe(created(0).id);
      expect(created(2).id).not.toBe(created(0).id);
      expect(draft.prompt).toBe('');
      expect(draft.deliveryError).toBeNull();
    });

    const NOT_LIVE = { ok: false, error: { code: 'session_not_live', message: 'not running' } };
    const settles = (answer: object, recorded: string, runtime: string) => {
      const row = { ...madeBy(0), runtime };
      mocks.find.mockResolvedValueOnce([row]).mockResolvedValue([{ ...row, permissionMode: recorded }]);
      mocks.setOption.mockResolvedValue(answer);
      initialSession.permissionMode = 'ai-review';
      mocks.navigate.mockClear();
    };
    it.each([
      ['running', { ok: true, value: { mode: { selected: 'native-review' } } }],
      ['never started', NOT_LIVE],
    ])('was made with another permission and is %s: it takes the one picked since, read back, and only then opens', async (_case, answer) => {
      await press();
      settles(answer, 'ai-review', 'acp');
      let confirm = () => {};
      const last = answer === NOT_LIVE ? mocks.record : mocks.setOption;
      last.mockReturnValueOnce(new Promise(resolve => { confirm = () => resolve(answer); }));
      await press();
      expect(last).toHaveBeenCalledOnce();
      expect(mocks.setOption).toHaveBeenCalledExactlyOnceWith({ conversationId: created(0).id, dimension: 'mode', value: 'native-review' });
      expect([mocks.navigate, mocks.acceptCreated, mocks.start].flatMap(({ mock }) => mock.calls), 'not opened before it is confirmed').toEqual([]);
      await act(async () => confirm());
      if (answer === NOT_LIVE) expect(mocks.record).toHaveBeenCalledWith(created(0).id, { dimension: 'permission', modeId: 'native-review' });
      expect(mocks.acceptCreated).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: created(0).id, permissionMode: 'ai-review' }));
      expect(mocks.navigate).toHaveBeenLastCalledWith('session', { projectId: 'project-1', sessionId: created(0).id });
      expect(mocks.toast).not.toHaveBeenCalled();
      expect(draft.prompt).toBe('');
    });

    it.each([
      ['running and reads back another one', { ok: true, value: { mode: { selected: 'native-full' } } }, 'full-access', 'acp'],
      ['running and refuses', { ok: false, error: { code: 'set_option_failed', message: 'refused' } }, 'full-access', 'acp'],
      ['never started and its record keeps its own', NOT_LIVE, 'full-access', 'acp'],
      ['a terminal', NOT_LIVE, 'ai-review', 'pty'],
    ])('was made with another permission and is %s: it is not opened, that is said, and the words stay for another agent', async (_case, answer, recorded, runtime) => {
      await press();
      settles(answer, recorded, runtime);
      await press();
      expect([mocks.navigate, mocks.acceptCreated, mocks.start, mocks.localSendMessage].flatMap(({ mock }) => mock.calls)).toEqual([]);
      expect(mocks.toast.mock.calls.map(([{ title }]) => title)).toEqual([expect.stringMatching(/“Approve for me”.*still has “Full access”/)]);
      expect(draft.prompt).toBe('first task');
      expect(draft.creating).toBe(false);
      expect(mocks.createSession).toHaveBeenCalledOnce();
      await press();
      expect(created(1)).toMatchObject({ permissionMode: 'ai-review', origin: { firstUtterance: 'first task' } });
      expect(created(1).id).not.toBe(created(0).id);
      expect(draft.prompt).toBe('');
    });

    it.each([
      ['rewritten', 'another task', 'another task'],
      ['added to', 'first task\nand more', 'and more'],
    ])('was made and the words were %s: it opens, and what it did not get stays in the box', async (_case, words, left) => {
      await press();
      mocks.find.mockResolvedValue([madeBy(0)]);
      draft.setPrompt(words);
      draft.setPending([file('later.txt')]);
      await press();
      expect(mocks.createSession).toHaveBeenCalledOnce();
      expect(draft.prompt).toBe(left);
      expect(draft.attachments.map(({ name }) => name)).toEqual(['later.txt']);
    });

    it('does not answer again: nothing is created and the words stay', async () => {
      await press();
      mocks.find.mockRejectedValue(Object.assign(new Error('cannot reach it'), { code: 'unreachable' }));
      await press();
      expect(mocks.createSession).toHaveBeenCalledOnce();
      expect(draft.prompt).toBe('first task');
      expect(draft.creating).toBe(false);
      expect(draft.deliveryError).toMatchObject({ kind: 'raw', detail: 'cannot reach it' });
    });

    it('does not answer and another computer is picked: the agent is created there', async () => {
      const machineOf = vi.spyOn(machineRegistry, 'machineOf').mockImplementation(id => id === 'project-2' ? 'new-computer' : 'old-computer');
      try {
        await press();
        mocks.find.mockRejectedValue(Object.assign(new Error('cannot reach it'), { code: 'unreachable' }));
        await press({ projectId: 'project-2' });
        expect(mocks.createSession).toHaveBeenCalledTimes(2);
        expect(mocks.createSession.mock.calls[1]![0].projectId).toBe('project-2');
        expect(created(1).id).not.toBe(created(0).id);
        expect(draft.prompt).toBe('');
      } finally { machineOf.mockRestore(); }
    });

    it('was made without its files, which follow a creation: another agent takes the words and the files', async () => {
      mocks.ensureAddress.mockResolvedValue({ chatId: 'agent-dm' });
      draft.setPending([file('brief.txt')]);
      await press();
      mocks.find.mockResolvedValue([madeBy(0)]);
      await press();
      expect(mocks.createSession).toHaveBeenCalledTimes(2);
      expect(created(1).id).not.toBe(created(0).id);
      expect(mocks.localSendMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: created(1).id }));
      expect(draft.pending).toEqual([]);
    });

    it('two tries, a file added between them: the first made it, so its words are not sent again', async () => {
      await press();
      draft.setPending([file('later.txt')]);
      mocks.createSession.mockRejectedValueOnce(new SessionHostReplyLost('reply lost'));
      await press();
      expect(created(1).id).toBe(created(0).id);
      mocks.find.mockResolvedValue([madeBy(0)]);
      await press();
      expect(mocks.createSession).toHaveBeenCalledTimes(2);
      expect(draft.prompt).toBe('');
      expect(draft.attachments.map(({ name }) => name)).toEqual(['later.txt']);
    });
  });

  it('only offers the existing retry when losing the connection before creating on an uninstalled host', async () => {
    initialSession.promptCapability = { kind: 'none', startupDelivery: 'startup-prompt' };
    const onHostLost = vi.fn(), onConfirmedCreationFailure = vi.fn<(retry: () => void) => void>();
    const birthFolder = { deviceId: 'remote-1', path: '/original' };
    mocks.installAgent.mockRejectedValueOnce(Object.assign(new Error('opaque transport text'), { code: 'unreachable' })).mockResolvedValueOnce({ success: true });
    await act(async () => root.render(React.createElement(Probe, { remoteInstall: true, birthChatId: 'group', agentCardChatId: 'group', birthFolder, onHostLost, onConfirmedCreationFailure })));
    await act(async () => latest!.handleCreateSession());
    expect(onHostLost).toHaveBeenCalledExactlyOnceWith(false);
    expect(mocks.createSession).not.toHaveBeenCalled();
    expect(onConfirmedCreationFailure).toHaveBeenCalledOnce();
    const retry = onConfirmedCreationFailure.mock.calls[0]![0];
    await act(async () => { retry(); retry(); });
    expect(mocks.createSession).toHaveBeenCalledOnce();
    expect(mocks.createSession.mock.calls[0]![0].birthGroup.folder).toEqual(birthFolder);
  });

  it('keeps the first sentence and retries an installation refusal without editing it', async () => {
    const detail = 'Failed to install codex on this machine: could not connect';
    mocks.createSession.mockRejectedValueOnce(new SessionCreationFailedError('harness-unavailable', {
      kind: 'harness-unavailable', reason: 'install-failed', providerId: 'codex', harnessName: 'Codex', detail,
    }));
    await act(async () => latest!.handleCreateSession());
    expect(latest!.deliveryError).toMatchObject({ kind: 'harness-unavailable', reason: 'install-failed', detail });
    expect(initialSession.prompt).toBe('make one task');
    await act(async () => latest!.handleCreateSession());
    const firstTurn = (index: number) => mocks.createSession.mock.calls[index]?.[0].sessionConfig.initialSession.origin.firstUtterance;
    expect(mocks.createSession).toHaveBeenCalledTimes(2);
    expect(firstTurn(1)).toBe(firstTurn(0));
    expect(latest!.deliveryError).toBeNull();
  });

  it('keeps a typed missing-engine failure with its target for the shared composer notice', async () => {
    mocks.createSession.mockRejectedValue(new SessionCreationFailedError('harness-unavailable', { kind: 'harness-unavailable', reason: 'missing', providerId: 'codex', harnessName: 'Codex', detail: 'missing executable' }));
    await act(async () => latest!.handleCreateSession());
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(latest!.deliveryError).toMatchObject({ kind: 'harness-unavailable', reason: 'missing', target: { leg: 'acp' } });
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it('a successful remote install continues through the existing create path', async () => {
    await act(async () => root.render(React.createElement(Probe, { remoteInstall: true })));
    act(() => latest?.handleCreateSession());
    await act(async () => {});
    expect(mocks.installAgent).toHaveBeenCalledExactlyOnceWith('codex', undefined, undefined);
    expect(mocks.createSession).toHaveBeenCalledTimes(1);
    expect(latest?.deliveryError).toBeNull();
    expect(mocks.onClose).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('keeps inline pictures in text order in the first turn (card=%s)', async card => {
    const links = ['a', 'b'].map((id, i) => ({ itemId: folderFile.itemId.slice(0, -1) + i, name: id + '.png' }));
    initialSession.attachments = links.map(({ name }) => ({ name, id: name, kind: 'image' }));
    initialSession.pendingAttachmentFiles = () => links.map(({ name }) => ({ id: name, file: new File(['img'], name, { type: 'image/png' }) }));
    initialSession.prompt = 'A![image](gugu-attachment:b.png)B![image](gugu-attachment:a.png)C';
    initialSession.placeAttachments = vi.fn(async () => links);
    mocks.holdTurnFile.mockResolvedValueOnce(links[0]).mockResolvedValueOnce(links[1]);
    mocks.ensureAddress.mockResolvedValue({ chatId: 'agent-dm' });
    if (card) {
      initialSession.sessionView = 'code';
      initialSession.sessionpage = { tui: { identity: 'addressable', messageTransport: 'local-session' } };
      initialSession.promptCapability = { kind: 'argv', startupDelivery: 'startup-prompt' };
    }
    await act(async () => root.render(React.createElement(Probe, card ? { agentCardChatId: 'chat-target' } : {})));
    await act(async () => latest?.handleCreateSession());
    const initial = mocks.createSession.mock.calls[0]?.[0].sessionConfig.initialSession;
    const text = card ? initial.initialPrompt : mocks.localSendMessage.mock.calls[0]?.[0].text;
    expect(text).toMatch(/^A!\[(图|Image) 1\]/);
    expect(text).toContain(`(gugu-file://${links[1]!.itemId})B![`);
    expect(text.endsWith(` 2](gugu-file://${links[0]!.itemId})C`)).toBe(true);
  });

  it('a first turn with files: the session is made with none queued, then the turn is sent linking them, each held to go into the agent\'s DM', async () => {
    attachFirstFile();
    mocks.ensureAddress.mockResolvedValue({ chatId: 'agent-dm' });
    await act(async () => root.render(React.createElement(Probe)));
    await act(async () => latest?.handleCreateSession());
    const initial = mocks.createSession.mock.calls[0]?.[0].sessionConfig.initialSession;
    expect(initial).not.toHaveProperty('initialQueue');
    // Held when it is submitted, so the opened session draws its picture at once: its words link it from the start.
    expect(initial.origin).toEqual({ kind: 'create', firstUtterance: `make one task\n\n${fileLine}` });
    expect(heldFor()).toEqual({});
    expect(initialSession.placeAttachments).not.toHaveBeenCalled();
    expect(mocks.ensureAddress).toHaveBeenCalledWith({ projectId: 'project-1', sessionId: initial.id });
    expect(mocks.localSendMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: initial.id, text: `make one task\n\n${fileLine}`,
      id: `${initial.id}:creation:0`, folderChatId: 'agent-dm' }));
    expect(mocks.localSendMessage.mock.calls[0]![0]).not.toHaveProperty('delivery');
    expect(initialSession.dropAttachment).toHaveBeenCalledWith('file');
    expect(latest?.deliveryError).toBeNull();
    expect(mocks.navigate).toHaveBeenCalled();
  });

  it('an agent born in a group: its first turn\'s files go into the group\'s folder, ❌ its DM', async () => {
    attachFirstFile();
    mocks.ensureAddress.mockResolvedValue({ chatId: 'agent-dm' });
    await act(async () => root.render(React.createElement(Probe, { birthChatId: 'chat-group-1' })));
    await act(async () => latest?.handleCreateSession());
    expect(heldFor()).toEqual({ folderChatId: 'chat-group-1' });
    expect(mocks.localSendMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: `make one task\n\n${fileLine}`, folderChatId: 'chat-group-1' }));
  });

  it('a first turn the outbox does not take keeps its files; sending again sends it to a new agent', async () => {
    attachFirstFile();
    mocks.ensureAddress.mockResolvedValue({ chatId: 'agent-dm' });
    mocks.localSendMessage.mockRejectedValueOnce(new Error('Session input outbox is not available for this account'));
    await act(async () => root.render(React.createElement(Probe)));
    await act(async () => latest?.handleCreateSession());
    expect(mocks.createSession).toHaveBeenCalledOnce();
    expect(initialSession.dropAttachment).not.toHaveBeenCalled();
    expect(mocks.drawn, 'its page stops saying it is being sent').toHaveBeenCalledExactlyOnceWith(null);
    expect(latest?.deliveryError).toMatchObject({ kind: 'raw' });
    await act(async () => root.render(React.createElement(Probe)));
    await act(async () => latest?.handleCreateSession());
    expect(mocks.createSession).toHaveBeenCalledTimes(2);
    expect(mocks.localSendMessage).toHaveBeenCalledTimes(2);
    expect(mocks.localSendMessage).toHaveBeenLastCalledWith(expect.objectContaining({ text: `make one task\n\n${fileLine}` }));
    expect(initialSession.dropAttachment).toHaveBeenCalledWith('file');
  });

  // ⭐ #5597 —— 创建这一层**不许**替用户改档。此前它拿 `unattended` 把 composer 选中的档
  // 无条件覆盖成 full-access,于是草稿上选只读、会话开成最松档,而且不报错(安全边界上的静默失效)。
  // 判据落在**严格档**上:覆盖那一版下面这条必然读到 full-access ⇒ 它会红。
  it('草稿选的严格档原样进落库载荷,❌ 不被无人值守覆盖(#5597)', async () => {
    initialSession.permissionMode = 'read-only';
    initialSession.autoApprove = false;
    await act(async () => root.render(React.createElement(Probe)));

    act(() => latest?.handleCreateSession());
    await act(async () => {});

    expect(mocks.createSession.mock.calls[0]?.[0].sessionConfig.initialSession)
      .toEqual(expect.objectContaining({ permissionMode: 'read-only' }));
  });

  it('#1570 the new session page has its platform preselection at once: put under the new id before creating, read again once it exists', async () => {
    initialSession.platformModel = 'glm-5.3-flash';
    mocks.selectionKey.mockReturnValue(['sessionPlatformSelection', 'account-1']);
    try {
      await act(async () => root.render(React.createElement(Probe)));
      act(() => latest?.handleCreateSession());
      await act(async () => {});

      expect(mocks.selectionSet).toHaveBeenCalledOnce();
      const [key, value] = mocks.selectionSet.mock.calls[0]!;
      const sessionId = mocks.createSession.mock.calls[0]?.[0].sessionConfig.initialSession.id;
      expect(key).toEqual([sessionId, 'codex', 'acp', null]);
      expect(value).toEqual({ agentDefault: null, sessionSelection: { modelId: 'glm-5.3-flash' } });
      expect(mocks.selectionSet.mock.invocationCallOrder[0]).toBeLessThan(mocks.createSession.mock.invocationCallOrder[0]!);
      expect(mocks.selectionRefresh).toHaveBeenCalledWith(...key);
    } finally {
      initialSession.platformModel = null;
    }
  });

  it('#1570 no signed-in account: nothing is put, and the session is still created', async () => {
    initialSession.platformModel = 'glm-5.3-flash';
    mocks.selectionKey.mockReturnValue(null);
    try {
      await act(async () => root.render(React.createElement(Probe)));
      act(() => latest?.handleCreateSession());
      await act(async () => {});

      expect(mocks.selectionSet).not.toHaveBeenCalled();
      expect(mocks.selectionRefresh).not.toHaveBeenCalled();
      expect(mocks.createSession).toHaveBeenCalledOnce();
    } finally {
      initialSession.platformModel = null;
    }
  });

  // hook 的通用处理:只给出生群、不带 agentCardChatId 时,群原样进建会话的参数(主进程据此在身份建出来时进群),坐普通座位。
  // 产品里现在没有这样的调用方 —— 群里「+ → 新建 Agent」走派任务,两个都带(见下一条)。
  it('只给出生群(不带 agentCardChatId):birthGroup 进落库参数,坐普通座位', async () => {
    await act(async () => root.render(React.createElement(Probe, { birthChatId: 'chat-group-1' })));
    act(() => latest?.handleCreateSession());
    await act(async () => {});
    expect(mocks.createSession.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ birthGroup: { chatId: 'chat-group-1', asTask: false } }));
  });

  // gugu-dev#181:对话里派的新任务(带着 Agent 卡 的落点)坐任务座位(不发入群提示)。
  it('对话里派的新任务:birthGroup 是任务座位', async () => {
    await act(async () => root.render(React.createElement(Probe, { birthChatId: 'chat-group-1', agentCardChatId: 'chat-group-1' })));
    act(() => latest?.handleCreateSession());
    await act(async () => {});
    expect(mocks.createSession.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ birthGroup: { chatId: 'chat-group-1', asTask: true } }));
  });

  it('hands the guide the same group card the host was asked to create', async () => {
    initialSession.promptCapability = { kind: 'none', startupDelivery: 'startup-prompt' };
    await act(async () => root.render(React.createElement(Probe, { birthChatId: 'chat-group-1', agentCardChatId: 'chat-group-1' })));
    await act(async () => latest?.handleCreateSession());
    expect(mocks.createSession).toHaveBeenCalledOnce();
    const request = mocks.createSession.mock.calls[0]?.[0];
    const input = request.sessionConfig.initialSession;
    expect(input).toMatchObject({ taskChatId: 'chat-group-1', initialMessageId: expect.any(String) });
    expect(mocks.onCreated).toHaveBeenCalledExactlyOnceWith({
      projectId: 'project-1', sessionId: expect.any(String), cardId: input.initialMessageId,
    });
  });

  // gugu-dev#2565: the group this device last read full is marked, so the chat is asked before anything is created.
  it('a group last read full (removed agents not counted) is marked seen full', async () => {
    const member = (id: string, account_status: string | null = null) => ({ id, account_status });
    mocks.groupSettings.mockReturnValue({ max_members: 2 });
    mocks.groupRoster.mockReturnValue({ humans: [member('owner')], agents: [member('a1', 'active'), member('gone', 'removed')] });
    await act(async () => root.render(React.createElement(Probe, { birthChatId: 'chat-group-1' })));
    act(() => latest?.handleCreateSession());
    await act(async () => {});
    expect(mocks.createSession.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ birthGroup: { chatId: 'chat-group-1', asTask: false, seenFull: true } }));
    mocks.groupSettings.mockReturnValue(undefined);
    mocks.groupRoster.mockReturnValue(undefined);
  });

  it('a group with a free seat by its last read is not marked', async () => {
    mocks.groupSettings.mockReturnValue({ max_members: 3 });
    mocks.groupRoster.mockReturnValue({ humans: [{ id: 'owner', account_status: null }], agents: [{ id: 'a1', account_status: 'active' }] });
    await act(async () => root.render(React.createElement(Probe, { birthChatId: 'chat-group-1' })));
    act(() => latest?.handleCreateSession());
    await act(async () => {});
    expect(mocks.createSession.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ birthGroup: { chatId: 'chat-group-1', asTask: false } }));
    mocks.groupSettings.mockReturnValue(undefined);
    mocks.groupRoster.mockReturnValue(undefined);
  });

  it('不从群里建:落库参数里没有 birthGroup', async () => {
    await act(async () => root.render(React.createElement(Probe)));
    act(() => latest?.handleCreateSession());
    await act(async () => {});
    expect(mocks.createSession.mock.calls[0]?.[0]).not.toHaveProperty('birthGroup');
  });

  it('startup-capable session-page provider puts the first text in the create payload and skips post-create delivery', async () => {
    initialSession.sessionView = 'code';
    initialSession.sessionpage = {
      'tui': { identity: 'addressable', messageTransport: 'local-session' },
    };
    initialSession.promptCapability = { kind: 'argv', startupDelivery: 'startup-prompt' };
    await act(async () => root.render(React.createElement(Probe)));

    act(() => latest?.handleCreateSession());
    await act(async () => {});

    expect(mocks.createSession.mock.calls[0]?.[0].sessionConfig.initialSession).toEqual(expect.objectContaining({
      initialPrompt: 'make one task',
    }));
    expect(mocks.localSendMessage).not.toHaveBeenCalled();
  });

  it('PTY startup with a card in a chat: the files go into that chat before creation and their links follow the words', async () => {
    attachFirstFile();
    initialSession.sessionView = 'code';
    initialSession.sessionpage = { 'tui': { identity: 'addressable', messageTransport: 'local-session' } };
    initialSession.promptCapability = { kind: 'argv', startupDelivery: 'startup-prompt' };
    await act(async () => root.render(React.createElement(Probe, { agentCardChatId: 'chat-target' })));
    try {
      await act(async () => latest?.handleCreateSession());
      expect(await placedIn()).toEqual({ chatId: 'chat-target', owner: 'owner' });
      expect(vi.mocked(initialSession.placeAttachments).mock.invocationCallOrder[0]).toBeLessThan(mocks.createSession.mock.invocationCallOrder[0]!);
      const initial = mocks.createSession.mock.calls.at(-1)?.[0].sessionConfig.initialSession;
      expect(initial.initialPrompt).toBe(`make one task\n\n${fileLine}`);
      expect(initial.taskChatId).toBe('chat-target');
      expect(mocks.localSendMessage).not.toHaveBeenCalled();
    } finally { initialSession.attachments = []; initialSession.placeAttachments = async () => []; }
  });

  it('PTY startup without a card: created with no first prompt; the turn, its files\' links after the words, is sent once the DM has them', async () => {
    attachFirstFile();
    mocks.ensureAddress.mockResolvedValue({ chatId: 'agent-dm' });
    initialSession.sessionView = 'code';
    initialSession.sessionpage = { 'tui': { identity: 'addressable', messageTransport: 'local-session' } };
    initialSession.promptCapability = { kind: 'argv', startupDelivery: 'startup-prompt' };
    await act(async () => root.render(React.createElement(Probe)));
    try {
      await act(async () => latest?.handleCreateSession());
      expect(mocks.createSession.mock.calls.at(-1)?.[0].sessionConfig.initialSession).not.toHaveProperty('initialPrompt');
      expect(heldFor()).toEqual({});
      expect(mocks.localSendMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: `make one task\n\n${fileLine}`, folderChatId: 'agent-dm' }));
      expect(mocks.localSendMessage.mock.calls[0]![0]).not.toHaveProperty('delivery');
    } finally { initialSession.attachments = []; initialSession.placeAttachments = async () => []; }
  });

  it('keeps a selected local-session mention in the startup queue text', async () => {
    const peerId = '11111111-1111-4111-8111-111111111111';
    const mentionContext = `@user:${peerId}: name: Codex 1; kind=agent; scope=local ACP session in this task; send with session_message to=user:${peerId}`;
    initialSession.sessionView = 'general';
    initialSession.sessionpage = {
      'acp': { identity: 'addressable', messageTransport: 'router' },
    };
    initialSession.promptCapability = { kind: 'none', startupDelivery: 'startup-prompt' };
    initialSession.prompt = `Ask @user:${peerId} to inspect the task`;
    initialSession.mentionContext = mentionContext;
    await act(async () => root.render(React.createElement(Probe)));

    act(() => latest?.handleCreateSession());
    await act(async () => {});

    expect(mocks.createSession.mock.calls[0]?.[0].sessionConfig.initialSession).toEqual(expect.objectContaining({
      initialQueue: [{
        text: `Ask @user:${peerId} to inspect the task`,
        hiddenContext: mentionContext,
        origin: 'manual',
      }],
    }));
  });

  it('an unmarked session-page provider keeps the legacy post-create message path', async () => {
    initialSession.sessionView = 'code';
    initialSession.sessionpage = {
      'tui': { identity: 'none', messageTransport: 'local-session' },
    };
    initialSession.promptCapability = { kind: 'keystroke' };
    await act(async () => root.render(React.createElement(Probe)));

    act(() => latest?.handleCreateSession());
    await act(async () => {});

    expect(mocks.createSession.mock.calls[0]?.[0].sessionConfig.initialSession)
      .not.toHaveProperty('initialPrompt');
    expect(mocks.localSendMessage).toHaveBeenCalledWith(expect.objectContaining({ text: 'make one task' }));
  });

  // L11 复核 58 补看 (125 10-06 05:24): the new-session memory is written after the session is up, never in its way.
  // Control (0fb0ea831d): written first and awaited — a failed write left a made session without its first line, and
  // the box said the task could not be created.
  it('a new-session memory that cannot be saved: the session is made, its first line sent, a light notice', async () => {
    vi.mocked(initialSession.rememberStartedConfiguration).mockRejectedValueOnce(new Error('settings unavailable'));
    initialSession.sessionView = 'code';
    initialSession.sessionpage = {
      'tui': { identity: 'none', messageTransport: 'local-session' },
    };
    initialSession.promptCapability = { kind: 'keystroke' };
    await act(async () => root.render(React.createElement(Probe)));

    act(() => latest?.handleCreateSession());
    await act(async () => {});

    expect(mocks.createSession).toHaveBeenCalledTimes(1);
    expect(mocks.localSendMessage).toHaveBeenCalledWith(expect.objectContaining({ text: 'make one task' }));
    expect(mocks.navigate).toHaveBeenCalledWith('session', expect.objectContaining({ projectId: 'project-1' }));
    expect(mocks.onClose).toHaveBeenCalled();
    expect(mocks.logError).toHaveBeenCalledWith('remember the started configuration failed', { error: 'settings unavailable' });
    expect(mocks.toast).toHaveBeenCalledWith({ title: 'Could not save defaults', description: 'settings unavailable', tier: 'warning' });
  });

  it('a first message the outbox could not take is sent again to a new agent', async () => {
    mocks.localSendMessage
      .mockRejectedValueOnce(new Error('Session input outbox is not available for this account'))
      .mockResolvedValueOnce({ id: 'local-id' });

    act(() => latest?.handleCreateSession());
    await act(async () => {});
    expect(initialSession.prompt).toBe('make one task');

    act(() => latest?.handleCreateSession());
    await act(async () => {});
    expect(mocks.createSession).toHaveBeenCalledTimes(2);
    expect(mocks.localSendMessage).toHaveBeenCalledTimes(2);
    expect(initialSession.prompt).toBe('');
  });

  it('a first message with files opens the session at once, as a task page sends: ❌ waiting for its files', async () => {
    let address!: (value: { chatId: string }) => void;
    mocks.ensureAddress.mockReturnValueOnce(new Promise(resolve => { address = resolve; }));
    attachFirstFile();
    await act(async () => root.render(React.createElement(Probe)));
    act(() => latest?.handleCreateSession());
    await act(async () => {});
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith('session', { projectId: 'project-1', sessionId: expect.any(String) });
    expect(mocks.localSendMessage).not.toHaveBeenCalled();
    await act(async () => address({ chatId: 'agent-dm' }));
    expect(mocks.localSendMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: `make one task\n\n${fileLine}` }));
  });

  it('identity-none TUI sends its first message as every other input', async () => {
    initialSession.sessionView = 'code';
    initialSession.sessionpage = {
      'tui': { identity: 'none', messageTransport: 'local-session' },
    };
    await act(async () => root.render(React.createElement(Probe)));

    act(() => latest?.handleCreateSession());
    await act(async () => {});

    expect(mocks.localSendMessage).toHaveBeenCalledWith(expect.objectContaining({ text: 'make one task' }));
  });

  // ⬇ P0(owner 现场撞出来):会话页建的会话,首轮曾经也走 IM 私聊投递 —— 于是它被 gugu IM 的
  // 链路裹上 listen-mode `<system_hint>` 送进终端(agent 以为自己在私聊里被叫到)、顺带建出私聊、
  // 触发 shell 的「agent 起来了」事件把人从会话页拽去聊天页。会话页与聊天页行为一模一样。
  //
  // 判据钉的是**首轮通道不读 messageTransport 声明**:provider 明明声明了 router(claude 的 tui 就是),
  // 会话页也**必须**走会话内投递,一次都不许碰私聊(firstTurnTransportOf 只看启动通道)。
  it('任务页创建:首轮走会话内投递,绝不经过 IM 私聊 —— 哪怕 provider 声明了 router', async () => {
    initialSession.sessionView = 'code';
    initialSession.sessionpage = {
      'tui': { identity: 'addressable', messageTransport: 'router' },
    };
    await act(async () => root.render(React.createElement(Probe)));

    act(() => latest?.handleCreateSession());
    await act(async () => {});

    expect(mocks.localSendMessage).toHaveBeenCalledWith(expect.objectContaining({
      text: 'make one task',
    }));
    // 留在会话页:导航到这条会话,它的 id 就是附件落盘时预留的那个。
    expect(mocks.navigate).toHaveBeenCalledWith('session', { projectId: 'project-1', sessionId: mocks.createSession.mock.calls[0]![0].sessionConfig.initialSession.id });
  });
  it.each(['', '\nnewer draft'])('consumes only the submitted startup draft after creation succeeds (extra=%s)', async extra => {
    let complete!: () => void;
    mocks.createSession.mockImplementationOnce((_params: unknown, options?: { onOptimistic?: () => void }) => {
      options?.onOptimistic?.();
      return new Promise<void>(resolve => { complete = resolve; });
    });
    initialSession.prompt = '  original draft  ';
    initialSession.promptCapability = { kind: 'none', startupDelivery: 'startup-prompt' };
    await act(async () => root.render(React.createElement(Probe)));
    await act(async () => latest?.handleCreateSession());
    expect(initialSession.prompt).toBe('  original draft  ');
    initialSession.prompt += extra;
    await act(async () => complete());
    expect(initialSession.prompt).toBe(extra.replace(/^\n/, ''));
    expect(mocks.navigate).toHaveBeenCalled();
  });

  it.each(['startup', 'local-session'])('consumes a successful %s draft when the page stays with its chat', async transport => {
    initialSession.promptCapability = transport === 'startup' ? { kind: 'none', startupDelivery: 'startup-prompt' } : { kind: 'keystroke' };
    if (transport === 'local-session') {
      initialSession.sessionView = 'code';
      initialSession.sessionpage = { tui: { identity: 'none', messageTransport: 'local-session' } };
    }
    await act(async () => root.render(React.createElement(Probe, { agentCardChatId: 'chat-1' })));
    await act(async () => latest?.handleCreateSession());
    expect(initialSession.prompt).toBe('');
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.start).toHaveBeenCalledOnce();
  });

  it('a task with no chat for its card (a project whose group is not known) opens, instead of starting where nobody sees it', async () => {
    initialSession.promptCapability = { kind: 'none', startupDelivery: 'startup-prompt' };
    await act(async () => root.render(React.createElement(Probe, { agentCardChatId: undefined })));
    await act(async () => latest?.handleCreateSession());
    expect(mocks.navigate).toHaveBeenCalledWith('session', { projectId: 'project-1', sessionId: expect.any(String) });
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it('a dispatched task whose workspace could not be prepared opens, instead of vanishing from the chat', async () => {
    mocks.viewKind.mockReturnValue('provision-error');
    initialSession.promptCapability = { kind: 'none', startupDelivery: 'startup-prompt' };
    await act(async () => root.render(React.createElement(Probe, { agentCardChatId: 'chat-1' })));
    await act(async () => latest?.handleCreateSession());
    expect(mocks.navigate).toHaveBeenCalledWith('session', { projectId: 'project-1', sessionId: expect.any(String) });
    // Its life would only fail the same way; the session page's retry prepares it again.
    expect(mocks.onCreated).toHaveBeenCalledExactlyOnceWith({ projectId: 'project-1', sessionId: expect.any(String) });
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it.each([
    ['ready', { result: 'ok' }],
    ['provision-error', { result: 'failed', reason: 'workspace-not-ready' }],
  ])('tells an agent as created only once its folder is ready: %s', async (kind, told) => {
    const eventSend = vi.fn();
    window.electronAPI = { eventSend } as never;
    try {
      mocks.viewKind.mockReturnValue(kind);
      await act(async () => root.render(React.createElement(Probe)));
      await act(async () => { await latest!.handleCreateSession(); });
      await settleInstallEvents();
      expect(eventSend.mock.calls.map(([, sent]) => sent.event)).toEqual([{ event: 'agent_create', engine: 'codex', ...told, duration_ms: expect.any(Number) }]);
    } finally { delete (window as { electronAPI?: unknown }).electronAPI; }
  });

  it('a successful PTY attachment delivery consumes the raw caption rather than the expanded prompt', async () => {
    attachFirstFile();
    mocks.ensureAddress.mockResolvedValue({ chatId: 'agent-dm' });
    initialSession.prompt = '  original caption  ';
    initialSession.sessionView = 'code';
    initialSession.sessionpage = { tui: { identity: 'none', messageTransport: 'local-session' } };
    initialSession.promptCapability = { kind: 'keystroke' };
    await act(async () => root.render(React.createElement(Probe)));
    await act(async () => latest?.handleCreateSession());
    expect(mocks.localSendMessage.mock.calls[0]?.[0].text).toBe(`original caption\n\n${fileLine}`);
    expect(initialSession.prompt).toBe('');
  });

  it('words edited after a first message that did not go are the ones sent, to a new agent', async () => {
    mocks.localSendMessage.mockRejectedValueOnce(new Error('response lost')).mockResolvedValueOnce({ id: 'retried', status: 'queued' });
    await act(async () => latest?.handleCreateSession());
    initialSession.prompt = 'edited after failure';
    await act(async () => root.render(React.createElement(Probe)));
    await act(async () => latest?.handleCreateSession());
    expect(mocks.localSendMessage.mock.calls.map(([request]) => request.text)).toEqual(['make one task', 'edited after failure']);
    expect(initialSession.prompt).toBe('');
    expect(mocks.createSession).toHaveBeenCalledTimes(2);
  });

  it('a terminal agent whose first message did not go: the next send takes the words and the newer ones to a new agent', async () => {
    attachFirstFile();
    mocks.ensureAddress.mockResolvedValue({ chatId: 'agent-dm' });
    initialSession.sessionView = 'code';
    initialSession.sessionpage = { tui: { identity: 'none', messageTransport: 'local-session' } };
    initialSession.promptCapability = { kind: 'keystroke' };
    mocks.localSendMessage.mockRejectedValueOnce(new Error('not delivered')).mockResolvedValueOnce({ id: 'retried', status: 'queued' });
    await act(async () => root.render(React.createElement(Probe)));
    await act(async () => latest?.handleCreateSession());
    expect(initialSession.prompt).toBe('make one task');
    initialSession.prompt += '\nnewer draft';
    await act(async () => root.render(React.createElement(Probe)));
    await act(async () => latest?.handleCreateSession());
    expect(mocks.createSession).toHaveBeenCalledTimes(2);
    expect(mocks.localSendMessage.mock.calls[1]?.[0].text).toContain('make one task\nnewer draft');
    expect(initialSession.prompt).toBe('');
  });

  it('a first-screen card\'s send: a failed create keeps it for the retry, the task made completes it', async () => {
    const draft = new ComposerDraft();
    draft.setHandoff({ sendWhenReady: false, words: 'make one task' });
    initialSession.draft = draft;
    try {
      mocks.createSession.mockRejectedValueOnce(new Error('credits exhausted'));
      await act(async () => root.render(React.createElement(Probe, { agentCardChatId: 'chat-1' })));
      await act(async () => latest?.handleCreateSession());
      expect(draft.handoff?.words).toBe('make one task');
      expect(draft.deliveryError).toMatchObject({ kind: 'raw', detail: 'credits exhausted' });
      await act(async () => latest?.handleCreateSession());
      expect(mocks.createSession).toHaveBeenCalledTimes(2);
      expect(draft.handoff).toBeNull();
    } finally { initialSession.draft = undefined; }
  });
});
