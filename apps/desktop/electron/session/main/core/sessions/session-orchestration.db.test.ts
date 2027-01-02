import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { formatDeliveryTimestamp } from '@gugu/core/local/agent/deliveryEnvelope';
import { openFixture } from '@tooling/utils/db';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { readOwnSessionExecution } from './orchestration/rows';
// @ts-expect-error The existing social MCP server is untyped JavaScript.
import { createGuguImServer, callTool as callSocialTool } from '../../../../mcp/gugu-im-server.mjs';
import { registerGuguSessionTools } from '../../../../../shared/mcp/gugu-session-tool';
import { HarnessNotInstalledError } from './impl/resolve-agent-executable';
import { IMPLICIT_SESSION_HOME_PROJECT_ID } from '@shared/core/projects/session-home-project';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionPaneTab } from '@gugu/session-core/session-record/contract';
import { SESSION_PREVIEW_CONCURRENCY } from '@gugu/session-core/session-record/contract';
import type { AppDb } from '@main/db/client';
import { setOwnerTimeZoneContext } from '@shared/core/automations/timezone';
import { resumeHostUpdate } from '../agent-status/resume-host-update';
import { sessionBootTasks } from '../boot-tasks';
import { setSessionMessageRouter } from './session-message-router';
import { setSessionHostLocale } from '../host-locale';
import { appsService } from '../apps/apps-root';
import { recordSessionSandbox } from '../../../../foundation/session-sandbox';

const mocks = vi.hoisted(() => ({
  /** The task search the panel runs (search-service); its own index is covered by its own tests. */
  searchSessionTurns: vi.fn(),
  /** The owner check reads the live runtime and the server; its rules are pinned in session-search-gate.test.ts. */
  ownerAsked: vi.fn(async (_sessionId: string, _reads: unknown) => {}),
  db: undefined as AppDb | undefined,
  groupFolders: vi.fn(async (_chatId: string): Promise<string[]> => []),
  newAgentPolicy: vi.fn(async (_chatId: string, _agentId: string | null): Promise<'allow' | 'confirm'> => 'allow'),
  startSession: vi.fn(),
  stopSession: vi.fn(),
  /** session-life (owner of ACP sessions): stops and archives are interrupts carrying a reason; restore hands it back. */
  lifeInterrupt: vi.fn(async (_sessionId: string, _event: { k: 'interrupt'; reason: string }): Promise<void> => undefined),
  lifeRestore: vi.fn(async (_sessionId: string, commit: (commitLife: () => void) => void) => commit(() => {})),
  /** Creation turns are admitted as pending rows (enqueue); an empty creation queue is an explicit start. */
  lifeEnqueue: vi.fn((_input: { sessionId: string; messageId: string; text: string; kind: string; turn?: unknown }) => ({ seq: 1, state: 'queued' })),
  lifeStart: vi.fn((_sessionId: string, _origin?: string): void => undefined),
  lifeRecover: vi.fn((_sessionId: string, _messageId: string, _allowStart: boolean): import('./session-life').QueuedDeliveryRecovery => ({ state: 'waiting' })),
  /** A session's LifeView kind (absent = dormant). */
  lifeKinds: {} as Record<string, string>,
  /** Why a session's last start failed, as session-life holds it. */
  lifeStartFailures: {} as Record<string, string>,
  /** A creation's start passing its identity stage. */
  lifeStartIdentity: vi.fn(async (_sessionId: string): Promise<'bound' | 'ended'> => 'bound'),
  /** The library's MCP servers (资源库). */
  libraryMcp: [] as Array<{ name: string; enabledByDefault: boolean }>,
  emit: vi.fn(),
  on: vi.fn(),
  openFileResultListener: undefined as ((result: { requestId: string; success: boolean; error?: string; openedWith?: string | null; tabs?: SessionPaneTab[]; closed?: boolean }) => void) | undefined,
  nextOpenFileResult: { success: true } as { success: boolean; error?: string; openedWith?: string | null; tabs?: SessionPaneTab[]; closed?: boolean },
  stat: vi.fn(),
  workspaces: new Map<string, { path: string; fileSystem: { stat: typeof vi.fn } }>(),
  summaries: {} as Record<string, Record<string, unknown>>,
  executionSummaries: {} as Record<string, Record<string, unknown>>,
  ptyStartSession: vi.fn(),
  ptyStopSession: vi.fn(),
  settleSessionExited: vi.fn(async (_params: { sessionId: string; projectId: string; byPerson?: true }): Promise<void> => undefined),
  sendMessage: vi.fn(),
  readAcceptedMessage: vi.fn(),
  SessionDirectDeliveryError: class SessionDirectDeliveryError extends Error {
    readonly code = 'SESSION_DIRECT_NOT_LIVE';
    constructor(sessionId: string, reason = 'target session is not live') {
      super(`[SESSION_DIRECT_NOT_LIVE] ${reason}: ${sessionId}`);
    }
  },
  /** 挂载着的会话(按会话 id):pty 会话的进程经它起停。 */
  mounted: new Map<string, { sessionPath: string | undefined; sessions: { startSession: unknown; stopSession: unknown; sendMessage: unknown; ownsSession: (id: string) => boolean } }>(),
  ensureSessionMounted: vi.fn(),
  installedExtensions: [] as Array<{
    manifest: { id: string; contributes: { tabs: Array<{ name: string; title?: string; opensFiles?: { session?: string[]; chat?: string[] }; perSession?: boolean }> } };
  }>,
  localAgentForSession: vi.fn(),
  listLocalModels: vi.fn(),
  listLocalPlatformModels: vi.fn(),
  assertLocalHarnessLaunchable: vi.fn(async (_pluginId: string, _transport: string) => {}),
  /** This suite supplies its host catalogue; production discovery belongs to its own tests. */
  listLocalHarnesses: vi.fn(),
  resolveProjectWorkspace: vi.fn(),
  resolveCreateEffort: vi.fn(),
  createModels: vi.fn(),
  /** The new-session box's two reads (`useEffectiveProvider`): the listed agents and which are installed. */
  listAgents: vi.fn(),
  listInstalled: vi.fn(),
  /** 开着的项目(按 id);没在里面 = 项目没打开。 */
  openProjects: new Set<string>(),
  tmuxEnabled: vi.fn(() => true),
  tmuxSessionNames: new Set<string>(),
  listTmuxSessionNames: vi.fn(async (): Promise<Iterable<string>> => []),
  killTmuxSession: vi.fn(async (_ctx: unknown, _name: string): Promise<void> => undefined),
  readSessionPreview: vi.fn(async (_sessionId: string): Promise<unknown> => ({
    ok: true,
    value: { running: false, now: null, ended: { kind: 'done', reason: 'end_turn' }, entries: [] },
  })),
}));

vi.mock('@main/core/acp/agent-status-bridge', () => ({
  acpAgentStatusBridge: { currentLive: (id: string) => mocks.executionSummaries[id] },
}));
vi.mock('@main/core/agents/controller', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@main/core/agents/controller')>();
  return {
    ...actual,
    agentsController: { ...actual.agentsController, list: () => mocks.listAgents(), listAgentInstallationStatus: () => mocks.listInstalled() },
  };
});

vi.mock('@main/core/search/search-service', () => ({ searchService: { searchSessionTurns: mocks.searchSessionTurns } }));
vi.mock('./session-search-gate', () => ({ assertOwnerAsked: mocks.ownerAsked, liveOwnerAskedReads: { live: true } }));
vi.mock('@main/db/client', () => ({
  get db() {
    if (!mocks.db) throw new Error('Test database not initialized');
    return mocks.db;
  },
}));
vi.mock('@main/core/acp/controller', () => ({
  peekAcpRuntimeClient: async () => null,
  getAcpRuntimeClient: async () => ({
    startSession: mocks.startSession,
    stopSession: mocks.stopSession,
  }),
}));
vi.mock('@main/core/acp/session-summary-reader', () => ({
  readAcpSessionSummaries: async () => mocks.summaries,
}));
vi.mock('@main/core/agent-hooks/agent-hook-service', () => ({
  agentHookService: { emitAgentEvent: vi.fn() },
}));
vi.mock('@main/core/agent-status/agent-status-writer', () => ({
  agentStatusWriter: {
    birth: vi.fn(async () => undefined),
    settleSessionExited: (params: { sessionId: string; projectId: string; byPerson?: true }) => mocks.settleSessionExited(params),
  },
}));
vi.mock('@main/core/projects/utils', () => ({
  resolveWorkspace: (_projectId: string, workspaceId: string) => mocks.workspaces.get(workspaceId),
  resolveSession: (_projectId: string, sessionId: string) => mocks.mounted.get(sessionId) ?? null,
}));
vi.mock('@main/core/projects/resolve-session', () => ({
  resolveSession: (_projectId: string, sessionId: string) => mocks.mounted.get(sessionId) ?? null,
}));
vi.mock('@main/core/projects/project-manager', () => ({
  projectManager: { getProject: (projectId: string) => (mocks.openProjects.has(projectId) ? { settings: {} } : null) },
}));
vi.mock('@main/core/mcp-library/service', () => ({ mcpLibraryService: { list: async () => mocks.libraryMcp } }));
// Whether the engine can run here is createSession's own check, pinned in its test.
vi.mock('@main/core/sessions/impl/harness-availability', () => ({ checkLocalHarnessAvailable: async () => null }));
vi.mock('@main/core/agents/agent-run-context', () => ({ resolveLocalAgentRunContext: async () => ({ cli: { kind: 'resolved', path: '/fixture/codex' } }) }));
vi.mock('@main/core/projects/settings/resolve-tmux-enabled', () => ({ resolveTmuxEnabled: () => mocks.tmuxEnabled() }));
vi.mock('@main/core/sessions/session-service', () => ({
  sessionService: { ensureSessionMounted: mocks.ensureSessionMounted },
}));
vi.mock('@main/core/pty/tmux-session-name', () => ({
  killTmuxSession: (ctx: unknown, name: string) => mocks.killTmuxSession(ctx, name),
  listTmuxSessionNames: () => mocks.listTmuxSessionNames(),
  makeTmuxSessionName: (ptySessionId: string) => `tmux:${ptySessionId}`,
  decodeTmuxSessionName: (name: string) => (name.startsWith('tmux:') ? name.slice('tmux:'.length) : null),
}));
vi.mock('@main/lib/events', () => ({ events: { emit: mocks.emit, on: mocks.on } }));
vi.mock('@main/core/sessions/session-life', () => ({ sessionLife: () => ({
  interrupt: mocks.lifeInterrupt, restore: mocks.lifeRestore, enqueue: mocks.lifeEnqueue, start: mocks.lifeStart,
  recoverQueuedDelivery: mocks.lifeRecover,
  // A terminal session's start is Life's; the provider start stands in for the engine it spawns.
  startAndAwait: (sessionId: string) => mocks.ptyStartSession(sessionId),
  // The projection a session's status is composed from: up and at rest unless a case says otherwise.
  status: (sessionId: string) => ({ kind: mocks.lifeKinds[sessionId] ?? 'ready', stage: null }),
  startFailure: (sessionId: string) => mocks.lifeStartFailures[sessionId] ?? null,
  awaitStartIdentity: (sessionId: string) => ({ outcome: mocks.lifeStartIdentity(sessionId), cancel: () => {} }),
}) }));
/** The creation turns session-life was handed for this session (admitCreationTurns' observable effect). */
const admittedTurns = (sessionId: string) => mocks.lifeEnqueue.mock.calls.map(([input]) => input).filter((input) => input.sessionId === sessionId);
/** Nothing started this session: no direct ACP runtime start, no admitted creation turn, no explicit Life start. */
function expectNothingStarted(): void {
  expect(mocks.startSession).not.toHaveBeenCalled();
  expect(mocks.lifeEnqueue).not.toHaveBeenCalled();
  expect(mocks.lifeStart).not.toHaveBeenCalled();
}
/** Sessions session-life was asked to interrupt for `reason`, in call order. */
const interruptedFor = (reason: string) => mocks.lifeInterrupt.mock.calls
  .filter(([, event]) => event.reason === reason).map(([sessionId]) => sessionId);
vi.mock('./sendMessage', () => ({
  sendMessage: mocks.sendMessage,
  readAcceptedMessage: mocks.readAcceptedMessage,
  SessionDirectDeliveryError: mocks.SessionDirectDeliveryError,
}));
vi.mock('@main/core/sessionpage/sessionpage-session-agent', async (importOriginal) => ({
  localAgentForSession: mocks.localAgentForSession,
  birthChatSeat: (await importOriginal<typeof import('@main/core/sessionpage/sessionpage-session-agent')>()).birthChatSeat,
}));
// 点名项目 → 项目根工作区那一步(登记 / 打开项目)由 create-session 自己的测试判;这里只看编排把谁交给它、落在哪。
vi.mock('../session-timeline/create-session', () => ({ resolveProjectWorkspace: mocks.resolveProjectWorkspace, resolveCreateEffort: mocks.resolveCreateEffort, createModels: mocks.createModels }));
vi.mock('@main/core/session-timeline/preview-rpc', () => ({ readSessionPreview: mocks.readSessionPreview }));
vi.mock('../apps/apps-root', () => ({
  appsService: () => ({
    list: () => ({ extensions: mocks.installedExtensions, invalid: [] }),
  }),
}));
vi.mock('../agents/session-platform-model-catalog', async (original) => ({
  ...await original<typeof import('../agents/session-platform-model-catalog')>(),
  listLocalPlatformModels: (...args: unknown[]) => mocks.listLocalPlatformModels(...args),
}));
vi.mock('../agents/session-discovery', async () => {
  const actual = await vi.importActual<typeof import('../agents/session-discovery')>('../agents/session-discovery');
  return {
  ...actual,
  listLocalHarnesses: () => mocks.listLocalHarnesses(),
  listLocalModels: (...args: unknown[]) => mocks.listLocalModels(...args),
  // 启动那道闸要起真的版本探针、解析真的可执行文件;这里只判编排在闸之后做什么。
  assertLocalHarnessLaunchable: (pluginId: string, transport: string) => mocks.assertLocalHarnessLaunchable(pluginId, transport),
  };
});

import {
  agentInstallationStatusUpdatedChannel,
  sessionOpenBrowserInPaneChannel,
  sessionOpenAppInPaneChannel,
  sessionOpenFileInPaneChannel,
} from '@shared/events/appEvents';
import {
  sessionPlatformModel,
  recordSessionPlatformModel,
} from './platform-model-selection';
import { readStartFailure } from '../session-timeline/start-failures';
import { sessionLifeSources, setSessionLifeSourceHost } from './session-life-host';
import { enqueuePending } from './session-pending';
import { getSessions } from './getSessions';
import { sessionBirthGroup, sessionPrivateFolder } from './session-birth-group';
import { recordReportedSessionModel, forgetReportedSessionModel } from './session-reported-model';
import { recordChildHarnessDefault } from './child-harness-default';
import type { NewSessionMemory } from '@shared/core/app-settings';
import { getPlugin } from '../agents/plugin-registry';
import { appSettingsService } from '@main/core/settings/settings-service';
import {
  messageSessionFrom,
  messageSessionDeliveryFrom,
  runRemoteSessionAction,
  runSessionAction,
  spawnSessionForApp,
  setRemotePaneOpener,
  setRemoteSessionViewers,
  setTabAppManifestReader,
  openSessionAppPagesOfApp,
  type SessionCallerContext,
  receivedMessageIds,
} from './session-orchestration';
import { stopExactSessionpageSession, stopSessionByPerson } from './session-transport-stop';
import type { RemoteSessionCaller, SessionpageSessionSummary } from '@gugu/session-core/session-record/contract';
import { sessionChangedChannel } from '@shared/core/sessions/sessionEvents';
import { setOtherMachines, type OtherMachines } from './session-family';
import { setEmdashIdentityProvisioner } from '@main/core/acp/emdash-mcp-injector';
import { setSessionIdentityHost } from './session-identity-host';
import {
  REMOTE_PANE_PAGE_NOT_FILE,
  REMOTE_PANE_QUEUED_NOTE,
  RemotePaneError,
  describeOutsideWorkspace,
  describePageOutsideWorkspace,
} from '../session-timeline/remote-pane';
import { setSessionNamer } from './session-name';
import { setSessionHostCopy } from '@main/core/host-copy';
import { hostCatalog } from '../../../../../shared/host-localization';

setSessionHostCopy(hostCatalog('zh-CN').sessionHost);

// Run the boot registration against the test's installed App catalog and the real Session tab reader.
const bootSource = readFileSync(new URL('../../embedded-boot.ts', import.meta.url), 'utf8');
const bootModule = ts.createSourceFile('embedded-boot.ts', bootSource, ts.ScriptTarget.Latest, true);
const manifestReaderRegistration = bootModule.statements.filter(ts.isExpressionStatement)
  .find(statement => ts.isCallExpression(statement.expression)
    && statement.expression.expression.getText(bootModule) === 'setTabAppManifestReader');
runInNewContext(manifestReaderRegistration?.getText(bootModule) ?? '', { appsService, setTabAppManifestReader });

// Sessions are named at creation by the host's namer (session-name.ts); number defaults per provider.
beforeEach(() => setSessionNamer({ defaultName: async (provider, taken) => `${provider} ${taken.length + 1}`, renameBound: async () => { throw new Error("no identities in this test") } }));
afterEach(() => setSessionNamer(null));
// A child born in a chat binds its identity there before its row (session-birth-identity.ts): the chat says yes here.
beforeEach(() => setEmdashIdentityProvisioner(async () => ({ guguAgentUserId: 'born-agent', chatId: '', admission: Promise.resolve() })));
afterEach(() => setEmdashIdentityProvisioner(null));

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Sessions on another machine that call this one (runRemoteSessionAction), living in chat-7. */
const REMOTE_CALLERS = ['remote-caller', 'remote-spawner'].map((conversationId) => ({
  deviceId: 'device-a', label: 'mac1',
  session: { conversationId, projectId: 'remote-project', parentConversationId: null, bornInChatId: 'chat-7' } as SessionpageSessionSummary,
}));

describe('session orchestration', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;
  const context: SessionCallerContext = {
    sessionId: 'caller',
    projectId: 'project-1',
    workspaceId: 'workspace-1',
  };

  beforeEach(async () => {
    fixture = await openFixture('empty');
    // These sessions have no social identity: the host reports none to remove.
    setSessionIdentityHost({ detachmentTarget: async () => null, archive: async () => null, release: async () => {}, restore: async () => {} });
    mocks.db = fixture.db;
    mocks.startSession.mockReset();
    mocks.stopSession.mockReset();
    mocks.lifeInterrupt.mockReset();
    mocks.lifeInterrupt.mockResolvedValue(undefined);
    mocks.lifeRestore.mockReset();
    mocks.lifeRestore.mockImplementation(async (_id, commit) => commit(() => {}));
    mocks.lifeEnqueue.mockClear();
    // The real durable queue: what a start would deliver, one row per message id.
    mocks.lifeEnqueue.mockImplementation((input) => enqueuePending(input as Parameters<typeof enqueuePending>[0]));
    mocks.lifeStart.mockClear();
    mocks.lifeRecover.mockReset();
    mocks.lifeRecover.mockReturnValue({ state: 'waiting' });
    mocks.emit.mockReset();
    mocks.on.mockReset();
    mocks.openFileResultListener = undefined;
    mocks.nextOpenFileResult = { success: true };
    mocks.on.mockImplementation((_channel: { name?: string }, listener) => {
      mocks.openFileResultListener = listener;
      return () => {
        if (mocks.openFileResultListener === listener) mocks.openFileResultListener = undefined;
      };
    });
    mocks.emit.mockImplementation((_channel, request) => {
      if (!request || typeof request !== 'object' || !('requestId' in request)) return;
      queueMicrotask(() => {
        mocks.openFileResultListener?.({
          requestId: String(request.requestId),
          ...mocks.nextOpenFileResult,
        });
      });
    });
    mocks.stat.mockReset();
    mocks.stat.mockImplementation(async (path: string) => ({
      success: true,
      data: { path, type: path.endsWith('/directory') ? 'directory' : 'file', size: 1 },
    }));
    mocks.startSession.mockResolvedValue({ success: true, data: { providerSessionId: 'native-child' } });
    mocks.stopSession.mockResolvedValue({ success: true, data: undefined });
    mocks.workspaces.clear();
    mocks.summaries = {};
    mocks.ptyStartSession.mockReset();
    mocks.ptyStopSession.mockReset();
    mocks.lifeKinds = {};
    mocks.lifeStartFailures = {};
    mocks.lifeStartIdentity.mockReset();
    mocks.lifeStartIdentity.mockResolvedValue('bound');
    mocks.libraryMcp = [];
    mocks.openProjects = new Set(['project-1', 'project-2', IMPLICIT_SESSION_HOME_PROJECT_ID]);
    mocks.sendMessage.mockReset();
    mocks.localAgentForSession.mockReset();
    mocks.localAgentForSession.mockResolvedValue(null);
    mocks.newAgentPolicy.mockReset();
    mocks.newAgentPolicy.mockResolvedValue('allow');
    mocks.listLocalModels.mockReset();
    mocks.listLocalModels.mockResolvedValue({ models: [] });
    mocks.listLocalHarnesses.mockReset();
    mocks.listLocalHarnesses.mockResolvedValue(['codex', 'claude'].map((id) => ({
      id, name: id, description: '', status: 'available', version: null, surfaces: ['acp', 'pty'], spawnable: true,
    })));
    mocks.listLocalPlatformModels.mockReset();
    mocks.listLocalPlatformModels.mockResolvedValue({
      models: [],
      meta: { available: false, reason: null },
    });
    mocks.sendMessage.mockResolvedValue({ id: 'delegation', status: 'accepted' });
    mocks.ptyStartSession.mockResolvedValue(undefined);
    mocks.ptyStopSession.mockResolvedValue(undefined);
    mocks.mounted.clear();
    mocks.resolveProjectWorkspace.mockReset();
    mocks.resolveCreateEffort.mockReset();
    mocks.createModels.mockReset();
    mocks.createModels.mockResolvedValue({ ok: false, error: { code: 'create_models_failed', message: 'no catalog in this test' } });
    mocks.resolveProjectWorkspace.mockImplementation(async (input: unknown) => ({
      ok: false,
      error: { code: 'project_not_found', message: `unexpected project resolution ${JSON.stringify(input)}` },
    }));
    mocks.ensureSessionMounted.mockReset();
    mocks.ensureSessionMounted.mockImplementation(async (sessionId: string) => {
      const workspaceId = workspaceOf(sessionId);
      const workspace = workspaceId ? mocks.workspaces.get(workspaceId) : undefined;
      if (!workspaceId || !workspace) throw new Error(`test session ${sessionId} has no mounted workspace`);
      mount(sessionId);
      return { path: workspace.path, workspaceId };
    });
    mocks.workspaces.set('workspace-1', { path: '/repo/ws-1', fileSystem: { stat: mocks.stat } });
    mocks.workspaces.set('workspace-2', { path: '/repo/ws-2', fileSystem: { stat: mocks.stat } });
    // These cases spawn on both transports: this computer has terminal mode on.
    await appSettingsService.update('terminal', { ...await appSettingsService.get('terminal'), enabled: true });

    fixture.sqlite.exec(`
      INSERT INTO projects (id, name, path) VALUES ('project-1', 'Project 1', '/repo');
      INSERT INTO projects (id, name, path) VALUES ('project-2', 'Project 2', '/other');
      INSERT INTO workspaces (id, type, path) VALUES ('workspace-1', 'local', '/repo/ws-1');
      INSERT INTO workspaces (id, type, path) VALUES ('workspace-2', 'local', '/repo/ws-2');
      UPDATE projects SET repository_workspace_id = 'workspace-1' WHERE id = 'project-1';
      INSERT INTO sessions (id, project_id, workspace_id, provider, runtime, config)
        VALUES ('caller', 'project-1', 'workspace-1', 'codex', 'acp', json_object('version', '1', 'type', 'acp', 'agentDisplayName', 'Caller', 'birthChatId', 'chat-7'));
    `);
    mount('caller');
    // The caller lives in a group (chat-7) that mounts its own folder and /other here: a session_spawn child lives in its tree's
    // group (spawnTreeHome), in one of its folders.
    groupMounts('/repo/ws-1', '/other');
  });

  afterEach(() => {
    setOtherMachines(null);
    setSessionIdentityHost(null);
    fixture.close();
    mocks.db = undefined;
    vi.unstubAllEnvs();
  });

  /** 这条会话的标题与「显式命名过的那个名字」——后者只在 config 上,前者两种来源同形。 */
  function namedRow(sessionId: string) {
    const row = fixture.sqlite.prepare(
      `SELECT config FROM sessions WHERE id = ?`
    ).get(sessionId) as { config: string | null };
    const config = row.config ? (JSON.parse(row.config) as { agentDisplayName?: string }) : {};
    return { agentDisplayName: config.agentDisplayName };
  }

  /** The envelope the last ACP child was handed: its delegation is its first pending row (#6497). */
  function lastAcpDelegationEnvelope() {
    return mocks.lifeEnqueue.mock.calls.at(-1)![0].text;
  }

  function childRows() {
    return fixture.sqlite.prepare(
      `SELECT id, workspace_id, parent_session_id, spawned_by_session_id
       FROM sessions WHERE id != 'caller' ORDER BY created_at, id`
    ).all() as Array<{ id: string; workspace_id: string | null; parent_session_id: string | null; spawned_by_session_id: string | null }>;
  }

  /** 这条会话挂载好了:pty 会话的进程经这个 provider 起停。 */
  function mount(sessionId: string): void {
    const workspaceId = workspaceOf(sessionId);
    mocks.mounted.set(sessionId, {
      sessionPath: workspaceId ? mocks.workspaces.get(workspaceId)?.path : undefined,
      sessions: {
        startSession: mocks.ptyStartSession,
        stopSession: mocks.ptyStopSession,
        sendMessage: vi.fn(),
        ownsSession: () => true,
      },
    });
  }

  /** /other 的根工作区(project-2):点名 cwd 时 resolveProjectWorkspace 交回的那一个。 */
  /**
   * The group a spawn is born in mounts these folders on this machine (by default the caller's own). The other machines
   * report the sessions that call from there, living in chat-7 as the local caller does (their tree's group: spawnTreeHome).
   */
  function groupMounts(...folders: string[]): void {
    mocks.groupFolders.mockReset();
    mocks.groupFolders.mockResolvedValue(folders.length ? folders : ['/repo/ws-1']);
    setOtherMachines({ groupFolders: mocks.groupFolders, newAgentPolicy: mocks.newAgentPolicy, sessions: async () => ({ sessions: REMOTE_CALLERS, unreached: [] }) } as unknown as OtherMachines);
  }

  function project2Root(): void {
    fixture.sqlite.exec(`INSERT INTO workspaces (id, type, path) VALUES ('workspace-p2', 'local', '/other');
      UPDATE projects SET repository_workspace_id = 'workspace-p2' WHERE id = 'project-2';`);
    mocks.workspaces.set('workspace-p2', { path: '/other', fileSystem: { stat: mocks.stat } });
    mocks.resolveProjectWorkspace.mockResolvedValue({ ok: true, value: { projectId: 'project-2', repositoryWorkspaceId: 'workspace-p2' } });
  }

  /** A session row of its own on this machine: `birthChatId` = the chat it was created in (none = in no chat, as before 12-11). */
  function insertSession(id: string, options: { parent?: string; birthChatId?: string } = {}): void {
    fixture.sqlite.prepare(
      `INSERT INTO sessions (id, project_id, workspace_id, provider, runtime, spawned_by_session_id, parent_session_id, config)
       VALUES (?, 'project-1', 'workspace-1', 'codex', 'acp', ?, ?, ?)`,
    ).run(id, options.parent ?? null, options.parent ?? null, JSON.stringify({ version: '1', type: 'acp', agentDisplayName: id, ...(options.birthChatId ? { birthChatId: options.birthChatId } : {}) }));
    mount(id);
  }

  function workspaceOf(sessionId: string): string | null {
    const row = fixture.sqlite
      .prepare('SELECT workspace_id FROM sessions WHERE id = ?')
      .get(sessionId) as { workspace_id: string | null } | undefined;
    return row?.workspace_id ?? null;
  }

  function insertPtyChild(
    id = 'pty-child',
    status = 'working',
    parentSessionId: string | null = null,
  ): void {
    fixture.sqlite
      .prepare(
        `INSERT INTO sessions (id, project_id, workspace_id, provider, runtime, agent_status,
           spawned_by_session_id, parent_session_id, config)
         VALUES (?, 'project-1', 'workspace-1', 'claude', 'pty', ?, 'caller', ?,
           json_object('version', '1', 'type', 'pty', 'agentDisplayName', 'Terminal child'))`
      )
      .run(id, status, parentSessionId);
    mount(id);
  }

  /**
   * stop 那一端交给状态写入者的「被打断」(真实产品里是 session-life 的停 → settleSessionExited)。
   * 本文件把 pty provider 整个桩掉了,所以这里直接写写入者会落下的那一句 —— **写**那一端由
   * `impl/session-provider-respawn.test.ts` 判,两边合起来才是一条链。
   */
  function markInterrupted(id: string): void {
    fixture.sqlite
      .prepare("UPDATE sessions SET agent_status = 'idle', agent_status_detail = 'plain' WHERE id = ?")
      .run(id);
  }

  // 真源 §4 F16(10-01):这台电脑上的 App 告诉一条会话一件事,与 session_message 的 session: 腿同一条投递,信封由 App 那一侧给。
  // 对照组(父提交 9951620de):App 走聊天(写一条悄悄话),根本不经过这一层。
  describe('from a sender that is not a session (messageSessionFrom)', () => {
    const envelope = (messageId: string, text: string) => `<app-envelope msg="${messageId}">${text}</app-envelope>`;

    it('persists the recovery reservation before requesting a startup', async () => {
      mocks.sendMessage.mockResolvedValue({ id: 'queued-stable', status: 'queued' });
      const order: string[] = [];
      mocks.lifeRecover.mockImplementation((_sessionId, _messageId, allowStart) => {
        order.push(allowStart ? 'start' : 'inspect');
        return { state: allowStart ? 'started' : 'needed', cause: 'startup failed' };
      });
      const reserve = vi.fn(async () => { order.push('persist'); return true; });
      await messageSessionDeliveryFrom(envelope, 'caller', 'pending', { keyScope: 'automation:a', recoverPending: reserve });
      expect(order).toEqual(['inspect', 'persist', 'start']);
    });

    it('does not request startup when persisting the reservation fails', async () => {
      mocks.sendMessage.mockResolvedValue({ id: 'queued-stable', status: 'queued' });
      mocks.lifeRecover.mockReturnValue({ state: 'needed', cause: 'startup failed' });
      await expect(messageSessionDeliveryFrom(envelope, 'caller', 'pending', {
        keyScope: 'automation:a', recoverPending: async () => { throw new Error('budget write failed'); },
      })).rejects.toThrow('budget write failed');
      expect(mocks.lifeRecover.mock.calls.map(call => call[2])).toEqual([false]);
    });

    it('host admission keeps queued visible while the App receipt remains compatible', async () => {
      mocks.sendMessage.mockResolvedValue({ id: 'queued-stable', status: 'queued' });
      expect(await messageSessionDeliveryFrom(envelope, 'caller', 'pending', { keyScope: 'automation:a', recoverPending: async () => false }))
        .toEqual({ id: 'queued-stable', status: 'queued', recovery: { state: 'waiting' } });
      expect(mocks.lifeRecover).toHaveBeenCalledWith('caller', 'queued-stable', false);
      mocks.lifeRecover.mockClear();
      expect(await messageSessionFrom(envelope, 'caller', 'pending', { keyScope: 'app:lens' })).toEqual({ id: 'queued-stable' });
      expect(mocks.lifeRecover).not.toHaveBeenCalled();
    });

    it('host admission uses the original stable run identity across queued recovery and admission', async () => {
      const receipt = { id: '022ebf62-18b2-4d78-987e-ddb02dd04c46', at: '2026-10-26T07:00:00.000Z' };
      mocks.sendMessage.mockImplementation(async params => ({ id: params.clientMessageId, status: 'queued' }));
      await messageSessionDeliveryFrom(envelope, 'caller', 'pending', { keyScope: 'automation:a', receipt, recoverPending: async () => true });
      const first = mocks.sendMessage.mock.calls.at(-1)![0];
      mocks.readAcceptedMessage.mockReturnValueOnce({ id: first.clientMessageId, sessionId: 'caller', content: first.text });
      mocks.sendMessage.mockImplementation(async params => ({ id: params.clientMessageId, status: 'delivered' }));
      mocks.lifeRecover.mockClear();
      expect(await messageSessionDeliveryFrom(() => 'changed', 'caller', 'later text',
        { keyScope: 'automation:a', receipt, recoverPending: async () => true })).toEqual({ id: first.clientMessageId, status: 'delivered' });
      expect(mocks.sendMessage.mock.calls.at(-1)![0]).toMatchObject({ clientMessageId: first.clientMessageId, text: first.text });
      expect(mocks.lifeRecover).not.toHaveBeenCalled();
    });

    it('host admission never requests recovery after an uncertain delivery', async () => {
      mocks.sendMessage.mockResolvedValueOnce({ id: 'unknown', status: 'outcome-unknown' });
      await expect(messageSessionDeliveryFrom(envelope, 'caller', 'pending',
        { keyScope: 'automation:a', recoverPending: async () => true })).rejects.toMatchObject({ code: 'SESSION_DIRECT_OUTCOME_UNKNOWN' });
      expect(mocks.lifeRecover).not.toHaveBeenCalled();
    });

    it('keeps a scheduled prompt pending through the default delivery path and resumes one input after restart', async () => {
      const { SessionLife } = await vi.importActual<typeof import('./session-life')>('./session-life');
      const { lifeStore } = await import('./session-pending');
      const actual = await vi.importActual<typeof import('./sendMessage')>('./sendMessage');
      const { noopLogger } = await import('@gugu/session-shared/logger');
      const { AutomationScheduler } = await import('../automations/automation-scheduler');
      const { runQueuedAutomation } = await import('../automations/runtime');
      const { setAgentScheduleDelivery } = await import('../automations/actions/deliverToAgent');
      const { createAgentSchedule, getAutomation } = await import('../automations/repo');
      setAgentScheduleDelivery(messageSessionDeliveryFrom);
      type Adapter = import('./session-life-adapter').LegAdapter;
      type Stage = import('@gugu/core/local/session-life/types').StageName;
      type Out = import('@gugu/core/local/session-life/types').StageOut;
      const dispatch = vi.fn<Adapter['dispatch']>(async () => ({ result: 'accepted', nativeReceiptId: 'scheduled-input' }));
      function runtime(platform: () => Promise<void>) {
        const owner = new SessionLife({ logger: noopLogger, sessions: () => ['caller'], store: () => lifeStore,
          adapter: () => ({ leg: 'acp', timing: 'next-tool-call',
            async run<K extends Stage>(at: K, _have: unknown, ctx: { gen: import('@gugu/core/local/session-life/types').Gen }): Promise<Out[K]> {
              if (at === 'platform') await platform();
              return (at === 'identity' ? { kind: 'bound', agentUserId: 'agent' } : { at, gen: ctx.gen, timing: 'next-tool-call' }) as Out[K];
            }, dispatch, teardown: async () => {}, onExit: () => () => {}, onAgent: () => () => {} }),
          forks: () => [], parentOf: () => null, ownedBy: async () => true,
          markRead: async () => {}, letGo: async () => {}, reportFailure: async () => {}, publish: () => {}, removed: () => {}, failed: vi.fn(), now: Date.now });
        mocks.lifeEnqueue.mockImplementation(input => owner.enqueue(input as Parameters<typeof owner.enqueue>[0]));
        mocks.lifeRecover.mockImplementation((...args) => owner.recoverQueuedDelivery(...args));
        return owner;
      }
      vi.useFakeTimers({ toFake: ['Date'] });
      const now = Date.now();
      let failStartup = true;
      const before = runtime(async () => {
        if (failStartup) throw new Error('controlled platform startup failure');
        await new Promise(() => {}); // A lost process never completes this continuation or signs out.
      });
      let after: InstanceType<typeof SessionLife> | undefined;
      let scheduler = new AutomationScheduler({ onRunStep: () => {}, onScheduledRunChanged: () => {} }, runQueuedAutomation);
      mocks.sendMessage.mockImplementation(actual.sendMessage);
      mocks.readAcceptedMessage.mockImplementation(actual.readAcceptedMessage);
      try {
        await before.signIn('owner');
        const { automation, nextRun } = await createAgentSchedule({ agentSessionId: 'caller', projectId: 'project-1',
          name: 'Reliable reminder', prompt: 'Resume this task once', provider: 'codex',
          triggerConfig: { expr: '', tz: 'UTC', at: now + 120_000 } });
        const runRow = () => fixture.sqlite.prepare('SELECT status, error FROM automation_runs WHERE id=?').get(nextRun!.id) as { status: string; error: string | null };
        vi.setSystemTime(now + 120_000);
        scheduler.start();
        await vi.waitFor(() => expect(runRow(), JSON.stringify(runRow())).toMatchObject({ status: 'queued' }));
        await before.quiescent('caller');
        expect(before.read('caller').kind).toBe('failed');
        expect((await getAutomation(automation.id))?.enabled).toBe(true);
        expect(dispatch).not.toHaveBeenCalled();
        failStartup = false;
        vi.setSystemTime(now + 122_000);
        await scheduler.drainQueue();
        await vi.waitFor(() => expect(JSON.parse(runRow().error ?? '{}').deliveryRecoveryAttempts).toBe(1));
        await vi.waitFor(() => expect(before.read('caller').stage?.at).toBe('platform'));
        // The old scheduler has returned its queued receipt before reconstructing its owner.
        await vi.waitFor(() => expect(runRow(), JSON.stringify(runRow())).toMatchObject({ status: 'queued' }));
        await scheduler.reload();
        scheduler.stop();

        const ready = Promise.withResolvers<void>();
        after = runtime(() => ready.promise);
        scheduler = new AutomationScheduler({ onRunStep: () => {}, onScheduledRunChanged: () => {} }, runQueuedAutomation);
        scheduler.start();
        await scheduler.reload();
        await vi.waitFor(() => expect(runRow(), JSON.stringify(runRow())).toMatchObject({ status: 'queued' }));
        expect(JSON.parse(runRow().error!).deliveryRecoveryAttempts).toBe(1);
        expect((await getAutomation(automation.id))?.enabled).toBe(true);
        expect(dispatch).not.toHaveBeenCalled();
        await after.signIn('owner');
        ready.resolve();
        await after.quiescent('caller');
        vi.setSystemTime(now + 124_000);
        await scheduler.drainQueue();
        await vi.waitFor(() => expect(runRow()).toEqual({ status: 'done', error: null }));
        await vi.waitFor(async () => expect((await getAutomation(automation.id))?.enabled).toBe(false));
        expect(dispatch).toHaveBeenCalledOnce();
        const sent = mocks.sendMessage.mock.calls.map(([input]) => input as { clientMessageId: string; text: string });
        expect(sent.length).toBeGreaterThanOrEqual(3);
        expect(new Set(sent.map(input => input.clientMessageId)).size).toBe(1);
        expect(new Set(sent.map(input => input.text)).size).toBe(1);
        expect(sent[0].text).toContain('Resume this task once');
        expect(dispatch.mock.calls[0][1].message.id).toBe(sent[0].clientMessageId);
        expect(fixture.sqlite.prepare('SELECT count(*) FROM session_pending').pluck().get()).toBe(1);
        expect(fixture.sqlite.prepare('SELECT count(*) FROM messages').pluck().get()).toBe(1);
        expect(fixture.sqlite.prepare('SELECT count(*) FROM sessions').pluck().get()).toBe(1);
      } finally {
        scheduler.stop();
        after?.beginHostQuit();
        before.beginHostQuit(); // Its failed start still waits to retry, after this case's database is gone.
        mocks.readAcceptedMessage.mockReset();
        vi.useRealTimers();
      }
    });

    it('recovers the same host update twice through real orchestration and queues one notice', async () => {
      const actual = await vi.importActual<typeof import('./sendMessage')>('./sendMessage');
      mocks.sendMessage.mockImplementation(actual.sendMessage);
      mocks.readAcceptedMessage.mockImplementation(actual.readAcceptedMessage);
      fixture.sqlite.exec("UPDATE sessions SET runtime='pty', config=json_set(config, '$.type', 'pty') WHERE id='caller'");
      const receive = vi.fn(async (_id: string, message: { id: string }) => ({ status: 'accepted' as const, messageId: message.id }));
      setSessionMessageRouter(receive);
      sessionBootTasks.clear('update-resume', 'caller');
      try {
        const lastExit = { reason: 'update', at: 1_793_598_000_000 } as const;
        await resumeHostUpdate(['caller'], lastExit, '0.3.1-beta.1129');
        await resumeHostUpdate(['caller'], lastExit, '0.3.1-beta.1129');
        expect(sessionBootTasks.snapshot().filter(failure => failure.operation === 'update-resume')).toEqual([]);
        // A terminal caller is Life's: the notice is its one pending row, delivered when Life runs it.
        expect(fixture.sqlite.prepare("SELECT count(*) FROM session_pending WHERE session_id='caller'").pluck().get()).toBe(1);
        expect(receive).not.toHaveBeenCalled();
        const rows = fixture.sqlite.prepare("SELECT content FROM messages WHERE session_id='caller'").all() as { content: string }[];
        expect(rows).toHaveLength(1);
        expect(rows[0].content).toContain('Your work was interrupted');
      } finally {
        setSessionMessageRouter(null);
        mocks.sendMessage.mockReset();
        mocks.readAcceptedMessage.mockReset();
      }
    });

    it('delivers session-direct in the bytes its envelope makes, with no caller session', async () => {
      mocks.sendMessage.mockResolvedValueOnce({ id: 'm1', status: 'delivered' });
      expect(await messageSessionFrom(envelope, 'caller', ' keep warm ', { keyScope: 'app:lens' })).toEqual({ id: 'm1' });
      const sent = mocks.sendMessage.mock.calls.at(-1)![0] as { sessionId: string; clientMessageId: string; text: string; kind: string };
      expect(sent).toMatchObject({ sessionId: 'caller', kind: 'session-direct' });
      expect(sent.text).toBe(`<app-envelope msg="${sent.clientMessageId}">keep warm</app-envelope>`);
    });

    it('keeps a scheduled retry on the stored receipt and preserves its original envelope', async () => {
      const receipt = { id: '022ebf62-18b2-4d78-987e-ddb02dd04c46', at: '2026-10-26T07:00:00.000Z' };
      mocks.sendMessage.mockRejectedValueOnce(new mocks.SessionDirectDeliveryError('caller', 'preparation unavailable'));
      await expect(messageSessionFrom(envelope, 'caller', 'first text', { keyScope: 'automation:one', receipt }))
        .rejects.toMatchObject({ code: 'SESSION_DIRECT_NOT_LIVE' });
      const first = mocks.sendMessage.mock.calls.at(-1)![0] as { clientMessageId: string; text: string };
      mocks.readAcceptedMessage.mockReturnValueOnce({ id: first.clientMessageId, sessionId: 'caller', content: first.text });
      mocks.sendMessage.mockResolvedValueOnce({ id: first.clientMessageId, status: 'delivered' });
      await expect(messageSessionFrom(() => 'changed envelope', 'caller', 'changed text', { keyScope: 'automation:one', receipt }))
        .resolves.toEqual({ id: first.clientMessageId });
      const second = mocks.sendMessage.mock.calls.at(-1)![0] as { clientMessageId: string; text: string };
      expect(second.clientMessageId).toBe(first.clientMessageId);
      expect(second.text).toBe(first.text);
    });

    it('a session that does not take it, or is not here: thrown with the reason', async () => {
      mocks.sendMessage.mockRejectedValueOnce(new mocks.SessionDirectDeliveryError('caller', 'target session could not be woken (gone)'));
      await expect(messageSessionFrom(envelope, 'caller', 'keep warm', { keyScope: 'app:lens' })).rejects.toThrow(/could not be woken/);
      await expect(messageSessionFrom(envelope, 'nobody', 'hi', { keyScope: 'app:lens' })).rejects.toThrow(/session not found/);
    });
  });

  // 排队 / 附带 / 同键替换是 App 的 `messageAgent` 走的那一条投递路上的参数(owner 10-09:agent 之间的 session_message
  // 只留默认插话,它的 schema 拒这几个字段,见 guguSessionMcp 测试)。编排层只做两件事:key 按发信方加前缀(两个发信方
  // 的同名 key 互不替换);排队碰到终端会话在任何投递之前拒绝。忙闲与替换本身归会话机(emdash-agent-registry / machine.ts),
  // 附带的存与冲归 session-deferred-messages。对照组(父提交 b3c2e3f03):action 上没有 delivery / key,sendMessage 收到的参数里也没有。
  describe('an App\'s queue / defer / key (messageAgent)', () => {
    const envelope = (messageId: string, text: string) => `<env msg="${messageId}">${text}</env>`;
    const app = { keyScope: 'app:lens' };
    beforeEach(() => {
      fixture.sqlite.exec(`
        INSERT INTO sessions (id, project_id, workspace_id, provider, runtime, config)
          VALUES ('peer', 'project-1', 'workspace-1', 'codex', 'acp', json_object('version', '1', 'type', 'acp', 'agentDisplayName', 'Peer'));
        INSERT INTO sessions (id, project_id, workspace_id, provider, runtime, config)
          VALUES ('term', 'project-1', 'workspace-1', 'codex', 'pty', json_object('version', '1', 'type', 'pty', 'agentDisplayName', 'Term'));
      `);
      mocks.sendMessage.mockImplementation(async (params: { clientMessageId: string }) => ({ id: params.clientMessageId, status: 'delivered' }));
    });
    const sentDelivery = () => (mocks.sendMessage.mock.calls.at(-1)![0] as { delivery?: unknown }).delivery;

    it.each([undefined, 'queue', 'defer'] as const)('refuses archived direct delivery %s before sending or storing local debt', async (delivery) => {
      fixture.sqlite.prepare("UPDATE sessions SET archived_at='2026-10-28T09:00:00Z' WHERE id='peer'").run();
      await expect(messageSessionFrom(envelope, 'peer', 'Archive marker', { ...(delivery ? { delivery } : {}), ...app }))
        .rejects.toMatchObject({ code: 'SESSION_ARCHIVED' });
      expect(mocks.sendMessage).not.toHaveBeenCalled();
      expect(fixture.sqlite.prepare("SELECT id FROM messages WHERE session_id='peer'").all()).toEqual([]);
      expectNothingStarted();
    });

    it('hands queue to the delivery, with the key scoped to the App', async () => {
      await messageSessionFrom(envelope, 'peer', 'paper 5', { delivery: 'queue', key: 'paper', ...app });
      expect(sentDelivery()).toEqual({ queue: true, coalesceKey: 'app:lens:paper' });
    });

    it('sends no delivery when none was asked for', async () => {
      await messageSessionFrom(envelope, 'peer', 'hi', app);
      expect(sentDelivery()).toBeUndefined();
    });

    it('refuses queue to a terminal session before sending anything', async () => {
      await expect(messageSessionFrom(envelope, 'term', 'x', { delivery: 'queue', ...app }))
        .rejects.toThrow(/session:term is a terminal session: delivery "queue" is not supported there/);
      expect(mocks.sendMessage).not.toHaveBeenCalled();
    });

    it('refuses a key without queue or defer', async () => {
      await expect(messageSessionFrom(envelope, 'peer', 'x', { key: 'paper', ...app }))
        .rejects.toThrow(/key replaces a message that is still waiting/);
      expect(mocks.sendMessage).not.toHaveBeenCalled();
    });

    // owner 10-14:App 页面由 agent 操作时,发信的是它的会话(`from`)—— 同 session_message,它不能发给自己。
    it('told from the session of the agent that works the page: it cannot tell itself', async () => {
      await expect(messageSessionFrom(envelope, 'peer', 'x', { from: 'peer', ...app })).rejects.toThrow(/session cannot message itself/);
      expect(mocks.sendMessage).not.toHaveBeenCalled();
      await messageSessionFrom(envelope, 'peer', 'x', { from: 'term', ...app });
      expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
    });

    // 附带:目标不在运行中 ⇒ 不送、不叫醒,存一行「已附带」(终端照收,投递是现成那条路);在运行中 ⇒ 当场按普通发送投出。
    const deferredRows = () => fixture.sqlite
      .prepare("SELECT session_id, content, json_extract(metadata, '$.state') AS state, json_extract(metadata, '$.key') AS key FROM messages")
      .all() as Array<{ session_id: string; content: string; state: string; key: string | null }>;

    it('keeps a deferred message for an idle session without sending it, its key scoped to the App, a terminal one too', async () => {
      expect(await messageSessionFrom(envelope, 'peer', 'paper 5', { delivery: 'defer', key: 'paper', ...app }))
        .toEqual({ id: expect.any(String), deferred: true });
      expect(await messageSessionFrom(envelope, 'term', 'paper 5', { delivery: 'defer', key: 'paper', ...app }))
        .toEqual({ id: expect.any(String), deferred: true });
      expect(mocks.sendMessage).not.toHaveBeenCalled();
      expect(deferredRows().map((row) => [row.session_id, row.state, row.key])).toEqual([
        ['peer', 'deferred', 'app:lens:paper'],
        ['term', 'deferred', 'app:lens:paper'],
      ]);
      expect(deferredRows()[0]!.content).toContain('paper 5');
    });

    it('sends a deferred message at once, the ordinary way, to a session already working', async () => {
      fixture.sqlite.prepare("UPDATE sessions SET agent_status = 'working' WHERE id = 'peer'").run();
      expect(await messageSessionFrom(envelope, 'peer', 'now', { delivery: 'defer', ...app })).toEqual({ id: expect.any(String) });
      expect(sentDelivery()).toBeUndefined();
      expect(deferredRows()).toEqual([]);
    });
  });

  // R 第 3 段(真源原则 13):App 起 agent 走 session_spawn 那一条起会话的路;没点名的照这个人上次自己新建的那条会话,
  // ❌ 不看页面开在哪条会话旁边。对照组(父提交 1a60bdbf45):extension-agents 自己那份继承,从页面所在的那条会话起。
  describe('an App starts a session (spawnSessionForApp)', () => {
    // An App's agent is answered once its start bound its identity.
    beforeEach(() => setEmdashIdentityProvisioner(async () => ({ guguAgentUserId: 'app-agent', chatId: 'dm', admission: Promise.resolve() })));
    afterEach(() => setEmdashIdentityProvisioner(null));
    const envelope = (messageId: string, text: string) => `<app-envelope msg="${messageId}">${text}</app-envelope>`;
    /** Settings' default agent, and the new-session memory (`newSessionMemory`) — what the box reads; its shape stands in for the terminal setting. */
    let defaultAgent: string | null = null;
    let memory: NewSessionMemory = { lastPicked: null, lastStarted: null, sessionView: 'code' };
    let settingsSpy: { mockRestore(): void } | undefined;
    const installed = (...ids: string[]) =>
      mocks.listInstalled.mockImplementation(async () => ids.map((id) => ({ id, status: 'available' })));
    beforeEach(() => {
      defaultAgent = null;
      memory = { lastPicked: null, lastStarted: null, sessionView: 'code' };
      mocks.listAgents.mockImplementation(async () =>
        ['codex', 'claude'].map((id) => ({ id, capabilities: { sessionpage: getPlugin(id).capabilities.sessionBundle.sessionpage } })),
      );
      installed('codex', 'claude');
      const realGet = appSettingsService.get.bind(appSettingsService);
      settingsSpy = vi
        .spyOn(appSettingsService, 'get')
        .mockImplementation(((key: string) => (key === 'defaultAgent' ? Promise.resolve(defaultAgent) : key === 'newSessionMemory' ? Promise.resolve(memory) : key === 'terminal' ? realGet('terminal').then((t) => ({ ...t, enabled: memory.sessionView === 'code' })) : realGet(key as never))) as never);
    });
    afterEach(() => settingsSpy?.mockRestore());
    function appRow(id: string) {
      return fixture.sqlite.prepare('SELECT provider, runtime, project_id, workspace_id, spawned_by_extension_id, parent_session_id FROM sessions WHERE id = ?').get(id);
    }

    it('starts on the explicitly named computer through the existing App RPC, without a local task', async () => {
      const appSpawn = vi.fn<OtherMachines['appSpawn']>(async () => ({ agentId: 'user:remote-agent' }));
      setOtherMachines({
        devices: async () => [], deviceRows: async () => [], isThisDevice: async () => false, newAgentPolicy: async () => 'allow', groupFolders: async () => [], runScript: vi.fn(), appSpawn,
        sessions: async () => ({ sessions: [], unreached: [] }), archive: vi.fn(),
        appMessage: vi.fn(), appCall: vi.fn(), appPut: vi.fn(), appBundle: vi.fn(), appHistory: vi.fn(), sessionHome: vi.fn(),
      });
      try {
        expect(await spawnSessionForApp({ chat: 'not_in_any_chat', extensionId: 'context', extensionName: 'Context', envelope, prompt: 'inspect', device: 'device:remote', cwd: '/remote/project', harness: 'codex' })).toEqual({ agentId: 'user:remote-agent' });
        expect(appSpawn).toHaveBeenCalledWith({ extensionId: 'context', extensionName: 'Context' }, 'remote', {
          action: 'spawn', prompt: 'inspect', spawn: expect.objectContaining({ cwd: '/remote/project', harness: 'codex' }),
        });
        expect(appSpawn.mock.calls[0]?.[2]?.spawn).not.toHaveProperty('device');
      } finally { setOtherMachines(null); }
    });

    it('stays local when the named device is this computer and passes a named folder through to placement', async () => {
      project2Root();
      const isThisDevice = vi.fn(async (_deviceId: string) => true);
      const appSpawn = vi.fn<OtherMachines['appSpawn']>();
      setOtherMachines({
        devices: async () => [], deviceRows: async () => [], isThisDevice, newAgentPolicy: async () => 'allow', groupFolders: async () => [], runScript: vi.fn(), appSpawn,
        sessions: async () => ({ sessions: [], unreached: [] }), archive: vi.fn(),
        appMessage: vi.fn(), appCall: vi.fn(), appPut: vi.fn(), appBundle: vi.fn(), appHistory: vi.fn(), sessionHome: vi.fn(),
      });

      const result = await spawnSessionForApp({ chat: 'not_in_any_chat',
        extensionId: 'board', envelope, prompt: 'inspect', device: 'device:local', cwd: ' /other ', harness: 'codex',
      });
      expect(isThisDevice).toHaveBeenCalledOnce();
      expect(isThisDevice).toHaveBeenCalledWith('local');
      expect(appSpawn).not.toHaveBeenCalled();
      expect(mocks.resolveProjectWorkspace).toHaveBeenCalledWith({ projectPath: '/other' });
      expect(result).toMatchObject({ projectId: 'project-2', workspaceId: 'workspace-p2' });
    });

    it('refuses a named remote device without an installed App name before attempting an RPC', async () => {
      const appSpawn = vi.fn<OtherMachines['appSpawn']>();
      setOtherMachines({
        devices: async () => [], deviceRows: async () => [], isThisDevice: async () => false, newAgentPolicy: async () => 'allow', groupFolders: async () => [], runScript: vi.fn(), appSpawn,
        sessions: async () => ({ sessions: [], unreached: [] }), archive: vi.fn(),
        appMessage: vi.fn(), appCall: vi.fn(), appPut: vi.fn(), appBundle: vi.fn(), appHistory: vi.fn(), sessionHome: vi.fn(),
      });

      await expect(spawnSessionForApp({ chat: 'not_in_any_chat',
        extensionId: 'board', envelope, prompt: 'inspect', device: 'device:remote',
      })).rejects.toThrow('App spawn needs the installed App name');
      expect(appSpawn).not.toHaveBeenCalled();
      expect(mocks.resolveProjectWorkspace).not.toHaveBeenCalled();
      expect(childRows()).toEqual([]);
    });

    it('refuses an App spawn that names no chat, before any placement', async () => {
      await expect(spawnSessionForApp({ extensionId: 'board', envelope, prompt: 'inspect', cwd: '/other' }))
        .rejects.toThrow('spawn.chat is required: the group the agent joins (getContext().chat.id), or "not_in_any_chat"');
      expect(mocks.resolveProjectWorkspace).not.toHaveBeenCalled();
      expect(childRows()).toEqual([]);
    });

    it('refuses an App spawn into a group outside its folders, naming them', async () => {
      groupMounts('/repo/ws-1');
      await expect(spawnSessionForApp({ extensionId: 'board', envelope, prompt: 'inspect', cwd: '/other', chat: 'chat-7' }))
        .rejects.toThrow(/cwd \/other is not in any of group chat-7's folders on this machine/);
      expect(childRows()).toEqual([]);
    });

    it.each([
      { operator: undefined, asked: null },
      { operator: 'caller', asked: 'operator-agent' },
    ])('asks the group before an App starts an agent in it, as $asked, and starts nothing unless allowed', async ({ operator, asked }) => {
      groupMounts('/other');
      project2Root();
      mocks.localAgentForSession.mockResolvedValue({ gugu_user_id: 'operator-agent' });
      mocks.newAgentPolicy.mockResolvedValue('confirm');
      await expect(spawnSessionForApp({ extensionId: 'board', bySession: operator, envelope, prompt: 'inspect', chat: 'chat-7' }))
        .rejects.toThrow('invite_confirmation_required');
      expect(mocks.newAgentPolicy).toHaveBeenCalledExactlyOnceWith('chat-7', asked);
      expect(childRows()).toEqual([]);
    });

    it('rejects a blank local App prompt before resolving its project', async () => {
      await expect(spawnSessionForApp({ chat: 'not_in_any_chat',
        extensionId: 'board', envelope, prompt: '   ', cwd: '/other',
      })).rejects.toThrow('prompt is required');
      expect(mocks.resolveProjectWorkspace).not.toHaveBeenCalled();
      expect(childRows()).toEqual([]);
    });

    it('naming nothing: the engine and shape the new-session memory holds — in the home project; started before it answers', async () => {
      project2Root();
      memory = { lastPicked: null, lastStarted: { provider: 'codex', providerChosenByUser: true }, sessionView: 'general' };
      const row = await spawnSessionForApp({ chat: 'not_in_any_chat', extensionId: 'board', envelope, prompt: ' keep it warm ' });
      expect(mocks.resolveProjectWorkspace).toHaveBeenCalledWith({ projectPath: '' });
      expect(appRow(row.id)).toEqual({
        provider: 'codex',
        runtime: 'acp',
        project_id: 'project-2',
        workspace_id: 'workspace-p2',
        spawned_by_extension_id: 'board',
        parent_session_id: null,
      });
      // Admitted before it answers: the App's envelope is the session's first pending row (session-life starts it).
      expect(mocks.startSession).not.toHaveBeenCalled();
      expect(admittedTurns(row.id)).toEqual([expect.objectContaining({ text: lastAcpDelegationEnvelope(), kind: 'session-direct' })]);
      expect(lastAcpDelegationEnvelope()).toMatch(/^<app-envelope msg="[^"]+">keep it warm<\/app-envelope>$/);
    });

    it('naming harness, transport and folder: that, there; born in the chat it names', async () => {
      project2Root();
      groupMounts('/other');
      const row = await spawnSessionForApp({ extensionId: 'board', envelope, prompt: 'x', harness: 'codex', transport: 'pty', cwd: '/other', chat: 'chat-7' });
      expect(mocks.resolveProjectWorkspace).toHaveBeenCalledWith({ projectPath: '/other' });
      expect(appRow(row.id)).toMatchObject({ provider: 'codex', runtime: 'pty', project_id: 'project-2' });
      // An App's agent is pulled into its chat on purpose: an ordinary seat, not a task seat.
      // #2599 the row keeps it: the left sidebar places the agent there, and its first mint joins it, after a restart too.
      const config = fixture.sqlite.prepare('SELECT config FROM sessions WHERE id = ?').get(row.id) as { config: string };
      expect(JSON.parse(config.config)).toMatchObject({ birthChatId: 'chat-7', birthJoinAnnounced: true });
      expect(await sessionBirthGroup(row.id)).toEqual({ chatId: 'chat-7', asTask: false });
    });

    // owner 10-14: started from a page an agent works — spawned by that agent, by session_spawn's rule (its child, whatever
    // project it lands in: owner 2026-10-30), and still the App's own agent.
    it('for the agent that works the page: spawned by it, its child even in a named folder; still the App\'s', async () => {
      project2Root();
      const relationsOf = (id: string) => fixture.sqlite.prepare('SELECT spawned_by_session_id, parent_session_id, spawned_by_extension_id FROM sessions WHERE id = ?').get(id);
      const child = await spawnSessionForApp({ chat: 'not_in_any_chat', extensionId: 'board', bySession: 'caller', envelope, prompt: 'x' });
      expect(relationsOf(child.id)).toEqual({ spawned_by_session_id: 'caller', parent_session_id: 'caller', spawned_by_extension_id: 'board' });
      const placed = await spawnSessionForApp({ chat: 'not_in_any_chat', extensionId: 'board', bySession: 'caller', envelope, prompt: 'x', cwd: '/other' });
      expect(relationsOf(placed.id)).toEqual({ spawned_by_session_id: 'caller', parent_session_id: 'caller', spawned_by_extension_id: 'board' });
    });

    // 125 (10-06 02:06): one choice for a new session, the box's (`resolveSessionProviderSelection`), wherever it
    // starts. Control (a8c9bb2450): only the last-started session counted — settings' default agent was ignored, and with
    // no history it refused where the box picks one.
    it('the box\'s order: the engine last started by the person (codex) over settings\' default (claude); with nothing remembered, the default', async () => {
      project2Root();
      defaultAgent = 'claude';
      memory = { lastPicked: null, lastStarted: { provider: 'codex', providerChosenByUser: true }, sessionView: 'code' };
      const remembered = await spawnSessionForApp({ chat: 'not_in_any_chat', extensionId: 'board', envelope, prompt: 'x' });
      expect(appRow(remembered.id)).toMatchObject({ provider: 'codex' });
      memory = { lastPicked: null, lastStarted: null, sessionView: 'code' };
      const byDefault = await spawnSessionForApp({ chat: 'not_in_any_chat', extensionId: 'board', envelope, prompt: 'x' });
      expect(appRow(byDefault.id)).toMatchObject({ provider: 'claude' });
    });

    // L11 复核 58 (125 10-06 05:01): the box does not count an engine it guessed (the factory preference) as memory; main took
    // the newest session's engine as memory, so a guessed claude outranked settings' codex there and not in the box. Control
    // (a8cac3652b): read the newest row — claude.
    it('an engine the box only guessed is no memory: settings\' default (codex) wins over a guessed claude, as in the box', async () => {
      project2Root();
      defaultAgent = 'codex';
      memory = { lastPicked: null, lastStarted: { provider: 'claude', providerChosenByUser: false }, sessionView: 'code' };
      const row = await spawnSessionForApp({ chat: 'not_in_any_chat', extensionId: 'board', envelope, prompt: 'x' });
      expect(appRow(row.id)).toMatchObject({ provider: 'codex' });
      // Picked by hand earlier, started as a guess since: the hand pick is the memory.
      memory = { ...memory, lastPicked: 'claude' };
      const picked = await spawnSessionForApp({ chat: 'not_in_any_chat', extensionId: 'board', envelope, prompt: 'x' });
      expect(appRow(picked.id)).toMatchObject({ provider: 'claude' });
    });

    it('on the engine last started, the model it started with — a platform model this computer still offers', async () => {
      project2Root();
      mocks.listLocalPlatformModels.mockResolvedValue({ models: [{ id: 'platform:gpt-5.6-luna' }], meta: { available: true, reason: null } });
      memory = { lastPicked: null, lastStarted: { provider: 'codex', platformModel: 'gpt-5.6-luna', providerChosenByUser: true }, sessionView: 'code' };
      const row = await spawnSessionForApp({ chat: 'not_in_any_chat', extensionId: 'board', envelope, prompt: 'x' });
      expect(await sessionPlatformModel(row.id)).toMatchObject({ modelId: 'gpt-5.6-luna' });
      // One no longer offered: the engine's own default, as the box drops it.
      memory = { ...memory, lastStarted: { provider: 'codex', platformModel: 'gone-model', providerChosenByUser: true } };
      const fallback = await spawnSessionForApp({ chat: 'not_in_any_chat', extensionId: 'board', envelope, prompt: 'x' });
      expect(await sessionPlatformModel(fallback.id)).toBeNull();
    });

    it('nothing remembered, no default: the box\'s pick of what is installed (Codex first); nothing usable: said, and nothing made', async () => {
      project2Root();
      installed('claude', 'codex');
      const picked = await spawnSessionForApp({ chat: 'not_in_any_chat', extensionId: 'board', envelope, prompt: 'x' });
      expect(appRow(picked.id)).toMatchObject({ provider: 'codex' });
      fixture.sqlite.exec(`DELETE FROM sessions WHERE id = '${picked.id}'`);
      installed();
      setSessionHostLocale('en-US');
      await expect(spawnSessionForApp({ chat: 'not_in_any_chat', extensionId: 'board', envelope, prompt: 'x' })).rejects.toThrow('No agent is installed on this computer yet. Install one from New task, then try again.');
      setSessionHostLocale('zh-CN');
      await expect(spawnSessionForApp({ chat: 'not_in_any_chat', extensionId: 'board', envelope, prompt: 'x' })).rejects.toThrow('这台电脑上尚未安装智能体。请先在「新建任务」中安装，然后重试。');
      expect(childRows()).toEqual([]);
    });

    // A person with no CLI sign-in: an App's first hand-off started on the engine's own model and stopped at its sign-in
    // prompt, where the box would have started on its default Gugu model. Control (dev 489b70fbb): platform model null.
    it('nothing remembered: the box\'s default for a new session (defaultCreateModel), a Gugu model', async () => {
      project2Root();
      installed('claude');
      mocks.listLocalPlatformModels.mockResolvedValue({ models: [{ id: 'platform:deepseek-v4.1-flash' }], meta: { available: true, reason: null } });
      mocks.createModels.mockResolvedValue({ ok: true, value: {
        harness: 'claude', transport: 'acp', selected: null, harnessState: 'ready', selectedCredential: 'uncredentialed', harnessAuth: 'signed-out',
        models: [{ id: 'sonnet', name: 'Sonnet', source: 'harness' }, { id: 'platform:deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', source: 'gugu' }],
      } });
      const row = await spawnSessionForApp({ chat: 'not_in_any_chat', extensionId: 'board', envelope, prompt: 'x' });
      expect(mocks.createModels).toHaveBeenCalledWith({ harness: 'claude', sessionView: 'general' });
      expect(await sessionPlatformModel(row.id)).toMatchObject({ modelId: 'deepseek-v4.1-flash' });
    });

    it('no title: named by the one rule for a new task (the engine default)', async () => {
      project2Root();
      const row = await spawnSessionForApp({ chat: 'not_in_any_chat', extensionId: 'board', envelope, prompt: 'x', harness: 'codex' });
      expect(namedRow(row.id).agentDisplayName).toMatch(/^codex \d+$/);
    });

    it('its start binds no identity: refused with the reason and taken back, so the App has nothing it cannot name', async () => {
      project2Root();
      mocks.lifeStartIdentity.mockRejectedValueOnce(new Error('the identity service refused'));
      await expect(spawnSessionForApp({ chat: 'not_in_any_chat', extensionId: 'board', envelope, prompt: 'x', harness: 'codex', transport: 'acp' }))
        .rejects.toThrow('the identity service refused');
      expect(childRows()).toEqual([]);
    });

    it('its engine does not start after the identity is bound: the agent is answered and stays, saying why', async () => {
      project2Root();
      mocks.localAgentForSession.mockResolvedValue({ gugu_user_id: 'app-agent' });
      mocks.ptyStartSession.mockRejectedValueOnce(new Error('codex exited with 127'));
      const row = await spawnSessionForApp({ chat: 'not_in_any_chat', extensionId: 'board', envelope, prompt: 'x', harness: 'codex', transport: 'pty' });
      expect(childRows().map((child) => child.id)).toEqual([row.id]);
      expect(fixture.sqlite.prepare('SELECT archived_at FROM sessions WHERE id = ?').get(row.id)).toEqual({ archived_at: null });
      expect(readStartFailure(row.id)).toBe('session_start_failed');
    });
  });

  // agent 的 session_* 跨机器(owner 2026-09-30 拍板):别的机器上的会话交给这台执行的动作。
  // 可见域:编排层的 runRemoteSessionAction(真 SQLite,引擎与 task 服务是替身);设备 RPC 那一段在 crossMachineSessions 的单测里。
  describe('from another machine (runRemoteSessionAction)', () => {
    const remoteCaller: RemoteSessionCaller = {
      deviceId: 'device-a',
      deviceLabel: 'mac1',
      sessionId: 'remote-caller',
      agentUserId: 'agent-remote',
      name: 'Claude 7',
      harness: 'codex',
      transport: 'acp',
      model: null,
      platformModel: null,
    };

    // A caller on another machine has no folder here: its group (chat-7) mounts one folder on this machine.
    beforeEach(() => groupMounts('/other'));

    function sessionWorkspace(): void {
      fixture.sqlite.prepare(`INSERT INTO projects (id, name, path, kind) VALUES (?, 'Task workspace', '/tasks', 'workspace')`).run(IMPLICIT_SESSION_HOME_PROJECT_ID);
      fixture.sqlite.exec(`INSERT INTO workspaces (id, type, path) VALUES ('workspace-home', 'local', '/tasks')`);
      fixture.sqlite.prepare(`UPDATE projects SET repository_workspace_id = 'workspace-home' WHERE id = ?`).run(IMPLICIT_SESSION_HOME_PROJECT_ID);
      mocks.workspaces.set('workspace-home', { path: '/tasks', fileSystem: { stat: mocks.stat } });
      mocks.resolveProjectWorkspace.mockResolvedValue({ ok: true, value: { projectId: IMPLICIT_SESSION_HOME_PROJECT_ID, repositoryWorkspaceId: 'workspace-home' } });
    }

    it.each([
      { action: { action: 'ask_user', questions: [] }, reason: 'cannot target another machine' },
      { action: { action: 'open_in_tab', url: 'https://example.test/', intent: 'preview' }, reason: 'has no meaning on another machine' },
    ] satisfies Array<{ action: Parameters<typeof runRemoteSessionAction>[1]; reason: string }>)(
      'keeps $action.action on the machine that owns the calling session',
      async ({ action, reason }) => {
        await expect(runRemoteSessionAction(remoteCaller, action)).rejects.toThrow(reason);
        expect(mocks.emit).not.toHaveBeenCalled();
        expectNothingStarted();
      },
    );

    it('uses the caller transport for a named remote model list and refuses an absent harness', async () => {
      await expect(runRemoteSessionAction({ ...remoteCaller, harness: null }, { action: 'list_models' }))
        .rejects.toThrow('the calling session has no harness');
      expect(mocks.listLocalModels).not.toHaveBeenCalled();

      await expect(runRemoteSessionAction({ ...remoteCaller, transport: 'pty' }, {
        action: 'list_models', harness: '  claude  ', force: true,
      })).resolves.toEqual({ models: [], output_modalities: ['text'] });
      expect(mocks.listLocalModels).toHaveBeenCalledExactlyOnceWith('claude', { force: true, transport: 'pty' });
    });

    it('without cwd lands in its group\'s only folder here, born in the group the calling session lives in', async () => {
      sessionWorkspace();
      groupMounts('/tasks');
      const result = await runRemoteSessionAction(remoteCaller, { action: 'spawn', prompt: 'inspect' }) as { session_id: string; message_route: unknown };
      expect(mocks.groupFolders).toHaveBeenCalledWith('chat-7');
      expect(mocks.resolveProjectWorkspace).toHaveBeenCalledWith({ projectPath: '/tasks' });
      expect(result).toMatchObject({ chat_id: 'chat-7' });
      expect(result.message_route).toEqual({ tool: 'message_send', chat_id: 'chat-7', to_user_ids: [`session:${result.session_id}`] });
      expect(workspaceOf(result.session_id)).toBe('workspace-home');
    });

    it('asks the group as the calling agent before starting a child from another machine, and starts nothing when refused', async () => {
      project2Root();
      mocks.newAgentPolicy.mockResolvedValue('confirm');
      await expect(runRemoteSessionAction(remoteCaller, { action: 'spawn', prompt: 'inspect', cwd: '/other' }))
        .rejects.toThrow('invite_confirmation_required');
      expect(mocks.newAgentPolicy).toHaveBeenCalledExactlyOnceWith('chat-7', 'agent-remote');
      expectNothingStarted();
    });

    it('places a remote child in the cwd it names, at that folder\'s root workspace', async () => {
      project2Root();
      const result = await runRemoteSessionAction(remoteCaller, { action: 'spawn', prompt: 'inspect', cwd: '/other' }) as { session_id: string };
      expect(mocks.resolveProjectWorkspace).toHaveBeenCalledWith({ projectPath: '/other' });
      expect(workspaceOf(result.session_id)).toBe('workspace-p2');
    });

    it('routes a remote child born in a chat to that chat, naming the child', async () => {
      project2Root();
      groupMounts('/other');
      const result = await runRemoteSessionAction(remoteCaller, { action: 'spawn', prompt: 'inspect', chat_id: 'chat-7' }) as { session_id: string; message_route: unknown };
      expect(result).toMatchObject({ chat_id: 'chat-7' });
      expect(result.message_route).toEqual({ tool: 'message_send', chat_id: 'chat-7', to_user_ids: [`session:${result.session_id}`] });
    });

    function configOf(sessionId: string): Record<string, unknown> {
      const row = fixture.sqlite.prepare('SELECT config FROM sessions WHERE id = ?').get(sessionId) as { config: string | null };
      return row.config ? (JSON.parse(row.config) as Record<string, unknown>) : {};
    }

    it('uses the target machine model catalog to validate thinking and persists the accepted level', async () => {
      project2Root();
      mocks.resolveCreateEffort.mockResolvedValueOnce({ ok: true, value: 'native-level' });
      const result = await runRemoteSessionAction({ ...remoteCaller, model: 'native-model' }, {
        action: 'spawn', prompt: 'inspect', cwd: '/other', thinking: 'native-level',
      }) as { session_id: string };
      expect(mocks.resolveCreateEffort).toHaveBeenCalledWith({ harness: 'codex', sessionView: 'general', model: 'native-model', effort: 'native-level' });
      expect(configOf(result.session_id)).toMatchObject({ effort: 'native-level' });
      expect(admittedTurns(result.session_id)).toHaveLength(1);
    });


    it('spawns a child nested under the caller on the other machine, recorded in config, and answers to its session id', async () => {
      project2Root();
      const result = (await runRemoteSessionAction(remoteCaller, {
        action: 'spawn',
        prompt: 'Train the model on this box.',
        cwd: '/other',
      })) as {
        session_id: string;
        parent_session_id: string | null;
        spawned_by_session_id: string | null;
        spawned_by_device_id?: string;
        message_route?: unknown;
      };

      // 挂在发起会话下(owner 2026-10-01):它在别的机器上,本机的两个外键装不下,记在 config。
      expect(result.parent_session_id).toBe('remote-caller');
      expect(result.spawned_by_session_id).toBe('remote-caller');
      expect(result.spawned_by_device_id).toBe('device-a');
      expect(childRows()).toEqual([
        expect.objectContaining({ id: result.session_id, parent_session_id: null, spawned_by_session_id: null }),
      ]);
      expect(configOf(result.session_id).spawnedByRemote).toEqual({
        deviceId: 'device-a',
        sessionId: 'remote-caller',
        agentUserId: 'agent-remote',
        name: 'Claude 7',
      });
      // 挂在谁下面单记一格(与 session_set_parent 同一种存法);spawnedByRemote 只记来历。
      expect(configOf(result.session_id).parentRemote).toEqual({ deviceId: 'device-a', sessionId: 'remote-caller' });
      // 工作目录是点名的那个目录的根工作区。
      expect(childRows()[0]!.workspace_id).toBe('workspace-p2');
      // 没点名群(chat_id):生在调用方那棵树的群里(spawnTreeHome),往来在那个群。
      expect(result.message_route).toEqual({ tool: 'message_send', chat_id: 'chat-7', to_user_ids: [`session:${result.session_id}`] });
      // 首句信封:发信人带机器名,地址是发起方的 session:(跨机器回得来)。
      const envelope = lastAcpDelegationEnvelope();
      expect(envelope).toContain('from="Claude 7 (mac1)"');
      expect(envelope).toContain('from_id="session:remote-caller"');
      expect(envelope).toContain('Train the model on this box.');
      // Its start is session-life's: the delegation is admitted as the first pending row; the start reads the
      // session row, which carries the project and the unattended permission mode.
      expect(admittedTurns(result.session_id)).toEqual([expect.objectContaining({ text: envelope })]);
      expect(mocks.startSession).not.toHaveBeenCalled();
      expect((await getSessions()).find((session) => session.id === result.session_id)).toMatchObject({
        projectId: 'project-2',
        permissionMode: 'full-access',
      });
    });

    it('keeps a child unnested when asked — the same choice as on one machine', async () => {
      project2Root();
      const flat = (await runRemoteSessionAction(remoteCaller, { action: 'spawn', prompt: 'x', parent_session_id: null, chat_id: 'chat-7' })) as { session_id: string; parent_session_id: string | null };
      expect(flat.parent_session_id).toBeNull();
      expect(configOf(flat.session_id)).not.toHaveProperty('parentRemote');
    });

    it('lets a remote spawner choose a parent on the receiving machine without changing provenance', async () => {
      project2Root();
      const child = await runRemoteSessionAction(remoteCaller, {
        action: 'spawn', prompt: 'x', cwd: '/other', parent_session_id: 'caller',
      }) as { session_id: string; parent_session_id: string | null; spawned_by_session_id: string };
      expect(child).toMatchObject({ parent_session_id: 'caller', spawned_by_session_id: 'remote-caller' });
      expect(fixture.sqlite.prepare('SELECT parent_session_id, spawned_by_session_id, project_id FROM sessions WHERE id = ?').get(child.session_id))
        .toEqual({ parent_session_id: 'caller', spawned_by_session_id: null, project_id: 'project-2' });
      expect(configOf(child.session_id)).not.toHaveProperty('parentRemote');
      expect(configOf(child.session_id).spawnedByRemote).toMatchObject({ deviceId: 'device-a', sessionId: 'remote-caller' });
      expect(await runRemoteSessionAction(remoteCaller, { action: 'children' })).toEqual([]);
      expect(await runSessionAction(context, { action: 'children' })).toEqual([expect.objectContaining({ session_id: child.session_id })]);
    });


    // owner 2026-10-30: folder and parent are orthogonal — naming a folder does not unhook the child from its spawner.
    it('spawns into a named folder on this machine at its root — still under the caller unless the parent is null', async () => {
      project2Root();
      const result = (await runRemoteSessionAction(remoteCaller, { action: 'spawn', prompt: 'x', cwd: '/other' })) as {
        session_id: string;
        parent_session_id: string | null;
      };
      expect(mocks.resolveProjectWorkspace).toHaveBeenCalledWith({ projectPath: '/other' });
      expect(result.parent_session_id).toBe('remote-caller');
      expect(configOf(result.session_id).parentRemote).toEqual({ deviceId: 'device-a', sessionId: 'remote-caller' });
      expect(childRows()[0]!.workspace_id).toBe('workspace-p2');
      const flat = (await runRemoteSessionAction(remoteCaller, { action: 'spawn', prompt: 'x', cwd: '/other', parent_session_id: null, chat_id: 'chat-7' })) as { session_id: string; parent_session_id: string | null };
      expect(flat.parent_session_id).toBeNull();
      expect(configOf(flat.session_id)).not.toHaveProperty('parentRemote');
      expect(configOf(flat.session_id).spawnedByRemote).toEqual(configOf(result.session_id).spawnedByRemote);
      expect(fixture.sqlite.prepare('SELECT project_id, workspace_id FROM sessions WHERE id = ?').get(flat.session_id))
        .toEqual({ project_id: 'project-2', workspace_id: 'workspace-p2' });
      expect(await runRemoteSessionAction(remoteCaller, { action: 'children' })).toEqual([
        expect.objectContaining({ session_id: result.session_id, parent_session_id: 'remote-caller', chat_id: 'chat-7' }),
      ]);
    });

    it('says which folder this machine cannot open, before creating anything', async () => {
      groupMounts('~/nope');
      await expect(runRemoteSessionAction(remoteCaller, { action: 'spawn', prompt: 'x', cwd: '~/nope' }))
        .rejects.toThrow('cwd ~/nope on this machine is not available');
      expect(childRows()).toEqual([]);
    });

    it('rejects a blank remote prompt before resolving its folder', async () => {
      await expect(runRemoteSessionAction(remoteCaller, {
        action: 'spawn', prompt: '   ', cwd: '/other',
      })).rejects.toThrow('prompt is required');
      expect(mocks.resolveProjectWorkspace).not.toHaveBeenCalled();
      expect(childRows()).toEqual([]);
    });

    it('asks for a harness when the remote caller has neither a harness nor a configured default', async () => {
      project2Root();
      await expect(runRemoteSessionAction({ ...remoteCaller, harness: null }, {
        action: 'spawn', prompt: 'inspect', cwd: '/other',
      })).rejects.toThrow('the calling session has no harness to inherit; pass harness from session_list_harnesses with device');
      expect(childRows()).toEqual([]);
      expectNothingStarted();
    });

    it('uses the explicit remote harness and native model ahead of the configured harness and inherited model', async () => {
      project2Root();
      const result = await runRemoteSessionAction({
        ...remoteCaller, childHarness: 'no-such-harness', platformModel: 'platform:missing-model',
      }, {
        action: 'spawn', prompt: 'inspect', harness: ' claude ', model: 'native-model', cwd: '/other',
      }) as { session_id: string };
      expect(fixture.sqlite.prepare('SELECT provider FROM sessions WHERE id = ?').get(result.session_id))
        .toEqual({ provider: 'claude' });
      expect(configOf(result.session_id)).toMatchObject({ model: 'native-model' });
      await expect(sessionPlatformModel(result.session_id)).resolves.toBeNull();
    });

    it('names an explicitly requested unsupported harness without attributing it to the caller defaults', async () => {
      project2Root();
      await expect(runRemoteSessionAction({ ...remoteCaller, childHarness: 'claude' }, {
        action: 'spawn', prompt: 'inspect', harness: 'no-such-harness', cwd: '/other',
      })).rejects.toThrow("harness 'no-such-harness' is not offered on this machine");
      expect(childRows()).toEqual([]);
    });

    it('stops a remote spawn cancelled during destination placement before probing the harness', async () => {
      project2Root();
      const controller = new AbortController();
      const reason = new Error('remote placement cancelled');
      mocks.assertLocalHarnessLaunchable.mockClear();
      mocks.resolveProjectWorkspace.mockImplementationOnce(async () => {
        controller.abort(reason);
        return { ok: true, value: { projectId: 'project-2', repositoryWorkspaceId: 'workspace-p2' } };
      });

      await expect(runRemoteSessionAction(remoteCaller, {
        action: 'spawn', prompt: 'inspect', cwd: '/other',
      }, controller.signal)).rejects.toBe(reason);
      expect(mocks.assertLocalHarnessLaunchable).not.toHaveBeenCalled();
      expect(childRows()).toEqual([]);
      expectNothingStarted();
    });

    it('checks an inherited harness against what this machine offers', async () => {
      project2Root();
      await expect(runRemoteSessionAction({ ...remoteCaller, harness: 'no-such-harness' }, {
        action: 'spawn',
        prompt: 'x',
      })).rejects.toThrow("harness 'no-such-harness' (inherited from the calling session) is not offered on this machine");
      expect(childRows()).toEqual([]);
    });

    // #7199 发起方 agent 配的子 agent 默认 harness 随自述带来,这台机器同样先用它、没配才继承。
    it('spawns on the calling agent\'s default harness for sub-agents when harness is omitted', async () => {
      project2Root();
      const snapshot = (await runRemoteSessionAction({ ...remoteCaller, childHarness: 'claude' }, {
        action: 'spawn',
        prompt: 'x',
      })) as { session_id: string };
      const row = fixture.sqlite.prepare('SELECT provider FROM sessions WHERE id = ?').get(snapshot.session_id) as { provider: string };
      expect(row.provider).toBe('claude');
    });

    it('checks the calling agent\'s default harness against what this machine offers, and says where it came from', async () => {
      project2Root();
      await expect(runRemoteSessionAction({ ...remoteCaller, childHarness: 'no-such-harness' }, {
        action: 'spawn',
        prompt: 'x',
      })).rejects.toThrow("harness 'no-such-harness' (the calling agent's default for sub-agents) is not offered on this machine");
      expect(childRows()).toEqual([]);
    });

    it('re-checks an inherited Gugu model against this machine\'s catalog instead of falling back to BYOK', async () => {
      project2Root();
      await expect(runRemoteSessionAction({ ...remoteCaller, platformModel: 'platform:missing-model' }, {
        action: 'spawn',
        prompt: 'x',
      })).rejects.toThrow(/platform:missing-model/);
      expect(childRows()).toEqual([]);
    });

    it('answers locate with only the sessions that are on this machine', async () => {
      await expect(runRemoteSessionAction(remoteCaller, {
        action: 'locate',
        session_ids: ['caller', 'somewhere-else'],
      })).resolves.toEqual({ session_ids: ['caller'] });
    });

    it('delivers a message with the remote sender on the envelope', async () => {
      mocks.sendMessage.mockResolvedValue({ id: 'm1', status: 'delivered' });
      const result = (await runRemoteSessionAction(remoteCaller, {
        action: 'message',
        session_ids: ['caller'],
        text: 'the run finished',
      })) as { recipients: Array<{ to: string; status: string }> };
      expect(result.recipients).toEqual([expect.objectContaining({ to: 'session:caller', status: 'delivered' })]);
      const sent = mocks.sendMessage.mock.calls.at(-1)![0] as { sessionId: string; text: string; kind: string };
      expect(sent.sessionId).toBe('caller');
      expect(sent.kind).toBe('session-direct');
      expect(sent.text).toContain('from="Claude 7 (mac1)"');
      expect(sent.text).toContain('from_id="session:remote-caller"');
    });

    it('reuses exact inbox identity and envelope bytes when a phone retries an acknowledged-or-unknown failure notice', async () => {
      // This assertion exercises the persisted timestamp, independent of the runner's timezone.
      vi.stubEnv('TZ', 'Asia/Shanghai');
      mocks.sendMessage.mockResolvedValue({ id: 'm1', status: 'delivered' });
      const action = { action: 'message' as const, session_ids: ['caller'], text: '这次手机任务没能完成，网络连接持续超时。',
        delivery_id: '022ebf62-18b2-4d78-987e-ddb02dd04c46', delivery_at: '2026-10-26T07:00:00.000Z' };
      await runRemoteSessionAction(remoteCaller, action);
      const first = mocks.sendMessage.mock.calls.at(-1)![0];
      await runRemoteSessionAction(remoteCaller, action);
      expect(mocks.sendMessage.mock.calls.at(-1)![0]).toEqual(first);
      expect(first.text).toContain(formatDeliveryTimestamp(action.delivery_at));
      await runRemoteSessionAction({ ...remoteCaller, sessionId: 'another-sender' }, action);
      expect(mocks.sendMessage.mock.calls.at(-1)![0].clientMessageId).not.toBe(first.clientMessageId);
      await expect(runRemoteSessionAction(remoteCaller, { ...action, delivery_at: undefined })).rejects.toThrow(/original timestamp/);
    });

    it('an agent\'s message durably queued in the recipient\'s session is queued, not failed (a failure invites a resend: a second copy)', async () => {
      mocks.sendMessage.mockImplementation(async (params) => ({ id: params.clientMessageId, status: 'queued' }));
      const result = (await runRemoteSessionAction(remoteCaller, { action: 'message', session_ids: ['caller'], text: 'the run finished' })) as
        { recipients: Array<{ to: string; status: string; message_id?: string; error?: unknown }> };
      expect(result.recipients).toEqual([{ to: 'session:caller', status: 'queued', message_id: expect.any(String) }]);
    });

    it('rejects missing text and targets before sending a message', async () => {
      await expect(runRemoteSessionAction(remoteCaller, {
        action: 'message', session_ids: ['caller'], text: '   ',
      })).rejects.toThrow('message text is required');
      await expect(runRemoteSessionAction(remoteCaller, {
        action: 'message', session_ids: [], text: 'inspect',
      })).rejects.toThrow('message requires at least one session target');
      expect(mocks.sendMessage).not.toHaveBeenCalled();
    });

    it('preserves a completed delivery when the next recipient is archived during the first send', async () => {
      insertPtyChild('later');
      mocks.sendMessage.mockImplementationOnce(async () => {
        fixture.sqlite.prepare("UPDATE sessions SET archived_at = '2026-10-28T09:00:00Z' WHERE id = 'later'").run();
        return { id: 'm1', status: 'delivered' };
      });
      await expect(runRemoteSessionAction(remoteCaller, {
        action: 'message', session_ids: ['caller', 'later'], text: 'inspect',
      })).resolves.toEqual({ recipients: [
        { to: 'session:caller', status: 'delivered', message_id: 'm1' },
        { to: 'session:later', status: 'failed', error: { code: 'SESSION_ARCHIVED', message: expect.any(String) } },
      ] });
      expect(mocks.sendMessage).toHaveBeenCalledOnce();
    });

    it('keeps a queued receipt when a later recipient fails outside the delivery protocol', async () => {
      insertPtyChild('later');
      const failure = new Error('delivery service unavailable');
      mocks.sendMessage
        .mockResolvedValueOnce({ id: 'm1', status: 'queued' })
        .mockRejectedValueOnce(failure);
      await expect(runRemoteSessionAction(remoteCaller, {
        action: 'message', session_ids: ['caller', 'later'], text: 'inspect',
      })).resolves.toEqual({ recipients: [
        { to: 'session:caller', status: 'queued', message_id: 'm1' },
        { to: 'session:later', status: 'failed', error: { code: 'SESSION_DIRECT_HOST_ERROR', message: failure.message } },
      ] });

      mocks.sendMessage.mockRejectedValueOnce(failure);
      await expect(runRemoteSessionAction(remoteCaller, {
        action: 'message', session_ids: ['caller'], text: 'inspect',
      })).rejects.toBe(failure);
    });

    it('propagates cancellation from the delivery even if the first recipient has a receipt', async () => {
      insertPtyChild('later');
      const controller = new AbortController();
      const reason = new Error('delivery cancelled');
      mocks.sendMessage
        .mockResolvedValueOnce({ id: 'm1', status: 'delivered' })
        .mockImplementationOnce(async () => {
          controller.abort(reason);
          throw reason;
        });

      await expect(runRemoteSessionAction(remoteCaller, {
        action: 'message', session_ids: ['caller', 'later'], text: 'inspect',
      }, controller.signal)).rejects.toBe(reason);
      expect(mocks.sendMessage.mock.calls.map(([request]) => request.signal)).toEqual([controller.signal, controller.signal]);
    });

    it('records an explicit source on the recipient and includes it in the delivered envelope', async () => {
      const source = 'gugu-chat://00000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002';
      mocks.sendMessage.mockResolvedValueOnce({ id: 'm1', status: 'delivered' });
      await runRemoteSessionAction(remoteCaller, {
        action: 'message', session_ids: ['caller'], text: 'inspect', source_link: source,
      });
      expect(configOf('caller')).toMatchObject({ activitySourceLinks: [source] });
      expect(mocks.sendMessage.mock.calls[0]?.[0].text).toContain(source);
    });

    it('reports a confirmed startup failure only in the sender’s queued receipt', async () => {
      mocks.lifeKinds.caller = 'failed';
      mocks.sendMessage.mockResolvedValue({ id: 'm1', status: 'queued' });
      const receipt = await runRemoteSessionAction(remoteCaller, { action: 'message', session_ids: ['caller'], text: 'hello' });
      expect(receipt).toEqual({ recipients: [{
        to: 'session:caller', status: 'queued', message_id: 'm1', recipient_note: 'Agent reported an error',
      }] });
      expect(mocks.sendMessage.mock.calls.at(-1)![0].text).not.toContain('Agent reported an error');
    });

    it('keeps the cloud message pending until native acceptance and formats its original time locally', async () => {
      const id = '8ff7b564-892b-4aa5-9d49-a85c1d5cb9ea';
      mocks.sendMessage.mockImplementation(async (params) => ({ id: params.clientMessageId, status: 'queued' }));
      const action = { action: 'message', session_ids: ['caller'], text: 'ready', client_message_id: id, client_message_at: '2026-10-26T01:00:00Z' } as const;
      const first = await runRemoteSessionAction(remoteCaller, action as never);
      const second = await runRemoteSessionAction(remoteCaller, action as never);
      expect(mocks.sendMessage.mock.calls.slice(-2).map(([params]) => params.clientMessageId)).toEqual([id, id]);
      expect(mocks.sendMessage.mock.calls.at(-1)![0].text).toContain(`at="${formatDeliveryTimestamp(action.client_message_at)}"`);
      expect(first).toEqual({ recipients: [expect.objectContaining({ to: 'session:caller', status: 'failed', message_id: id, error: {code:'SESSION_DIRECT_QUEUED',message:expect.any(String)} })] });
      expect(second).toEqual(first);
    });

    // owner 10-17:发信方自己说的发完以后去向与回的是哪条 —— 收件这台机器写上信封属性,正文不动;取值不对在投递前就拒。
    it('writes the sender\'s then / reply_to_message_id on the envelope, and refuses a then it does not know', async () => {
      mocks.sendMessage.mockResolvedValue({ id: 'm1', status: 'delivered' });
      await runRemoteSessionAction(remoteCaller, {
        action: 'message',
        session_ids: ['caller'],
        text: 'waiting on the build',
        then: 'wait',
        reply_to_message_id: 'msg:6f1e2d3c-4b5a-4c6d-8e7f-0a1b2c3d4e5f',
      });
      const sent = mocks.sendMessage.mock.calls.at(-1)![0] as { text: string };
      expect(sent.text.split('\n')[0]).toMatch(/ then="wait" in_reply_to="msg:6f1e2d3c-4b5a-4c6d-8e7f-0a1b2c3d4e5f">$/);
      expect(sent.text).toContain('<![CDATA[waiting on the build]]>');

      const calls = mocks.sendMessage.mock.calls.length;
      await expect(runRemoteSessionAction(remoteCaller, {
        action: 'message',
        session_ids: ['caller'],
        text: 'x',
        then: 'sleep',
      } as never)).rejects.toThrow(/then must be one of "continue", "wait", "stop"/);
      await expect(runRemoteSessionAction(remoteCaller, {
        action: 'message',
        session_ids: ['caller'],
        text: 'x',
        reply_to_message_id: 'asked',
      })).rejects.toThrow(/reply_to_message_id must be a msg:<uuid>/);
      await expect(runRemoteSessionAction(remoteCaller, {
        action: 'message',
        session_ids: ['caller'],
        text: 'x',
        reply_to_message_id: 'msg:the build failed, stop waiting',
      })).rejects.toThrow(/reply_to_message_id must be a msg:<uuid>/);
      expect(mocks.sendMessage.mock.calls.length).toBe(calls);
    });

    it('lists the children a remote caller spawned here, and only those', async () => {
      project2Root();
      const spawned = (await runRemoteSessionAction(remoteCaller, {
        action: 'spawn',
        prompt: 'x',
      })) as { session_id: string };
      await runSessionAction(context, { action: 'spawn', prompt: 'a local child' });
      const children = (await runRemoteSessionAction(remoteCaller, { action: 'children' })) as Array<{ session_id: string }>;
      expect(children.map((child) => child.session_id)).toEqual([spawned.session_id]);
    });

    it('needs session_id for get / stop / archive — the caller is not on this machine', async () => {
      await expect(runRemoteSessionAction(remoteCaller, { action: 'get' })).rejects.toThrow(/get needs session_id/);
      await expect(runRemoteSessionAction(remoteCaller, { action: 'get', session_id: 'caller' }))
        .resolves.toEqual(expect.objectContaining({ session_id: 'caller' }));
    });

    it('does not open tabs on another machine', async () => {
      await expect(runRemoteSessionAction(remoteCaller, { action: 'open_in_tab', url: 'https://example.com', intent: 'pinned' }))
        .rejects.toThrow(/own pane/);
    });
  });

  describe('stopExactSessionpageSession', () => {
    const exactTarget = {
      projectId: 'project-1',
      sessionId: 'caller',
    };

    it('a person\'s stop from the task page is the same stop: the status writer hears it, a side chat only stops its entry', async () => {
      await stopSessionByPerson('caller');
      expect(mocks.lifeInterrupt).toHaveBeenCalledExactlyOnceWith('caller', { k: 'interrupt', reason: 'user-stop' });
      expect(mocks.settleSessionExited).toHaveBeenCalledWith({ sessionId: 'caller', projectId: 'project-1', byPerson: true });
      mocks.lifeInterrupt.mockClear();
      mocks.settleSessionExited.mockClear();
      await stopSessionByPerson('side-chat-without-a-row');
      expect(mocks.lifeInterrupt).toHaveBeenCalledExactlyOnceWith('side-chat-without-a-row', { k: 'interrupt', reason: 'user-stop' });
      expect(mocks.settleSessionExited).not.toHaveBeenCalled();
    });

    // Retargeted: an ACP stop is now session-life's interrupt (default reason user-stop), never a direct runtime stop.
    it('stops the exact ACP conversation through session-life as a user stop', async () => {
      await expect(stopExactSessionpageSession(exactTarget)).resolves.toBe(true);
      expect(mocks.lifeInterrupt).toHaveBeenCalledExactlyOnceWith('caller', { k: 'interrupt', reason: 'user-stop' });
      expect(mocks.stopSession).not.toHaveBeenCalled();
      expect(mocks.settleSessionExited).toHaveBeenCalledWith({ sessionId: 'caller', projectId: 'project-1', byPerson: true });
    });

    it.each(['idle-reap', 'version-switch'] as const)('carries the %s reason to session-life unchanged', async (reason) => {
      await expect(stopExactSessionpageSession({ ...exactTarget, reason })).resolves.toBe(true);
      expect(mocks.lifeInterrupt).toHaveBeenCalledExactlyOnceWith('caller', { k: 'interrupt', reason });
      expect(mocks.stopSession).not.toHaveBeenCalled();
      // Only a person's stop settles a failure; the product's own stops leave it as it is.
      expect(mocks.settleSessionExited).toHaveBeenLastCalledWith({ sessionId: 'caller', projectId: 'project-1' });
    });

    it('does not stop a same-id target whose project is stale', async () => {
      await expect(stopExactSessionpageSession({
        ...exactTarget,
        projectId: 'project-2',
      })).resolves.toBe(false);
    });

    it('surfaces an ACP stop failure unchanged', async () => {
      mocks.lifeInterrupt.mockRejectedValueOnce(new Error('ACP stop exploded'));
      await expect(stopExactSessionpageSession(exactTarget)).rejects.toThrow('ACP stop exploded');
    });

    it('stops the exact PTY conversation through session-life', async () => {
      fixture.sqlite
        .prepare(
          `INSERT INTO sessions (id, project_id, workspace_id, provider, runtime, config)
           VALUES ('pty-exact', 'project-1', 'workspace-1', 'claude', 'pty', json_object('version', '1', 'type', 'pty', 'agentDisplayName', 'PTY exact'))`
        )
        .run();
      mount('pty-exact');

      await expect(stopExactSessionpageSession({
        projectId: 'project-1',
        sessionId: 'pty-exact',
      })).resolves.toBe(true);
      expect(mocks.lifeInterrupt).toHaveBeenCalledExactlyOnceWith('pty-exact', { k: 'interrupt', reason: 'user-stop' });
      expect(mocks.ptyStopSession).not.toHaveBeenCalled();
      // 挂载会广播 session:provisioned,渲染层据此把会话准备起来、把刚停的进程又拉起来(#4377)。
      expect(mocks.ensureSessionMounted).not.toHaveBeenCalled();
    });

    describe('a PTY session this host has not mounted (lazy reattach after an account-process restart)', () => {
      const cold = { projectId: 'project-1', sessionId: 'pty-cold' };
      const coldTmuxName = 'tmux:project-1:pty-cold:pty-cold';
      beforeEach(() => {
        fixture.sqlite
          .prepare(
            `INSERT INTO sessions (id, project_id, workspace_id, provider, runtime, config)
             VALUES ('pty-cold', 'project-1', 'workspace-1', 'claude', 'pty', json_object('version', '1', 'type', 'pty', 'agentDisplayName', 'PTY cold'))`
          )
          .run();
        mocks.openProjects = new Set(['project-1']);
        mocks.tmuxEnabled.mockImplementation(() => true);
        mocks.tmuxSessionNames = new Set();
        mocks.listTmuxSessionNames.mockImplementation(async () => mocks.tmuxSessionNames);
        mocks.killTmuxSession.mockClear().mockImplementation(async (_, name) => { mocks.tmuxSessionNames.delete(name); });
        mocks.listTmuxSessionNames.mockClear();
        mocks.settleSessionExited.mockClear();
      });
      afterEach(() => {
        mocks.openProjects = new Set();
      });

      it('kills its engine still running in tmux and settles it as exited — without mounting it', async () => {
        mocks.tmuxSessionNames = new Set(['tmux:other', coldTmuxName]);

        await expect(stopExactSessionpageSession(cold)).resolves.toBe(true);
        expect(mocks.killTmuxSession).toHaveBeenCalledExactlyOnceWith(expect.anything(), coldTmuxName);
        expect(mocks.settleSessionExited).toHaveBeenCalledWith({ sessionId: 'pty-cold', projectId: 'project-1', byPerson: true });
        // 挂载会广播 session:provisioned,渲染层据此把刚停的进程又拉起来(#4377)。
        expect(mocks.ensureSessionMounted).not.toHaveBeenCalled();
        expect(mocks.ptyStopSession).not.toHaveBeenCalled();
      });

      it('kills nothing when tmux has no session of that name: only the exact name is ever killed', async () => {
        mocks.tmuxSessionNames = new Set(['tmux:project-1:pty-cold-2:pty-cold-2']);

        await expect(stopExactSessionpageSession(cold)).resolves.toBe(true);
        expect(mocks.killTmuxSession).not.toHaveBeenCalled();
        // The stop itself still records the interrupt, once.
        expect(mocks.settleSessionExited).toHaveBeenCalledExactlyOnceWith({ sessionId: 'pty-cold', projectId: 'project-1', byPerson: true });
      });

      it('stops the tmux engine even when the task mount exists but has not reattached its process', async () => {
        mount(cold.sessionId);
        mocks.mounted.get(cold.sessionId)!.sessions.ownsSession = () => false;
        mocks.tmuxSessionNames.add(coldTmuxName);

        await expect(stopExactSessionpageSession(cold)).resolves.toBe(true);
        expect(mocks.killTmuxSession).toHaveBeenCalledExactlyOnceWith(expect.anything(), coldTmuxName);
        expect(mocks.ptyStopSession).not.toHaveBeenCalled();
        expect(mocks.ensureSessionMounted).not.toHaveBeenCalled();
      });

      it('stops the surviving engine even if the project now runs without tmux', async () => {
        mocks.tmuxEnabled.mockImplementation(() => false);
        mocks.tmuxSessionNames.add(coldTmuxName);

        await expect(stopExactSessionpageSession(cold)).resolves.toBe(true);
        expect(mocks.killTmuxSession).toHaveBeenCalledExactlyOnceWith(expect.anything(), coldTmuxName);
        expect(mocks.ensureSessionMounted).not.toHaveBeenCalled();
      });

      it('stops a surviving engine without requiring its project to be opened first', async () => {
        mocks.openProjects = new Set();
        mocks.tmuxSessionNames.add(coldTmuxName);

        await expect(stopExactSessionpageSession(cold)).resolves.toBe(true);
        expect(mocks.killTmuxSession).toHaveBeenCalledExactlyOnceWith(expect.anything(), coldTmuxName);
      });
    });

  });
  it('fully default spawn is a session of its own in the caller workspace, nests under the caller, and starts through ACP', async () => {
    const result = (await runSessionAction(context, {
      action: 'spawn',
      prompt: 'Implement the parser.',
    })) as { session_id: string; parent_session_id: string | null };

    expect(result.parent_session_id).toBe('caller');
    // #4117: the spawner needs zero discovery steps — the result names the route back to the child.
    // #4191: atomic tool face — the route names the tool itself; no action field survives.
    // #4562: the unified union schema takes to:[typed address], so the route hands back exactly that.
    // #4566 + spawnTreeHome: no chat_id named, the child is born in its tree's group (the caller's), and the route talks there.
    expect((result as { message_route?: unknown }).message_route).toEqual({
      tool: 'message_send',
      chat_id: 'chat-7',
      to_user_ids: [`session:${result.session_id}`],
    });
    expect(childRows()).toEqual([
      expect.objectContaining({
        id: result.session_id,
        parent_session_id: 'caller',
        spawned_by_session_id: 'caller',
      }),
    ]);
    // #5665 child 是一条独立会话,只共用 caller 的工作目录。
    expect(childRows()[0]!.workspace_id).toBe('workspace-1');
    // session-life starts it from the session row (workspace + unattended permission mode); nothing here starts the runtime.
    expect(mocks.startSession).not.toHaveBeenCalled();
    expect((await getSessions()).find((session) => session.id === result.session_id)).toMatchObject({
      workspaceId: 'workspace-1',
      permissionMode: 'full-access',
    });
    // #6497 the default (codex) ACP child's delegation is its first pending row (one queue), not the legacy outbox.
    const [turn, ...rest] = admittedTurns(result.session_id);
    expect(rest).toEqual([]);
    expect(turn?.text).toContain('Implement the parser.');
    expect(mocks.lifeStart).not.toHaveBeenCalled();
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  // #6497 —— 每一家 ACP 都走这条,❌ 不再只有 claude。outbox 那条要等启动**完成之后**才投首条委托,
  // 而此刻打开的聊天面并进了同一次启动、恰好在这段空档里醒来:cell 读成「ready、空闲、没有首轮」,
  // 被 #4949 的空 cell 护栏判成「The engine could not start」(真 Electron、dev 构建实测 4/4,判死比首轮起跑早 37 ms)。
  // 首条委托在记录建出来那一刻就进 cell 的启动队列,这段空档就不存在。
  it.each(['claude', 'codex'])('routes a %s ACP child delegation through the ACP cell startup queue', async (harness) => {
    const result = (await runSessionAction(context, {
      action: 'spawn',
      prompt: 'Record this delegation in the child transcript.',
      harness,
      transport: 'acp',
    })) as { session_id: string };

    // The delegation is admitted into session-life's queue once, at the child's launch. That pending row is its
    // transcript row too: nothing records the same message a second time (that insert collided with it and failed the
    // spawn after the child was already queued, so a caller's retry made a second child).
    expect(mocks.startSession).not.toHaveBeenCalled();
    // #6823 the envelope is the host's, so its origin says so.
    const [turn, ...more] = admittedTurns(result.session_id);
    expect(more).toEqual([]);
    expect(turn).toMatchObject({ sessionId: result.session_id, kind: 'session-direct', turn: { kind: 'prompt', origin: 'communication' } });
    expect(turn!.text).toContain('Record this delegation in the child transcript.');
    expect(fixture.sqlite.prepare('SELECT message_id AS id FROM session_pending WHERE session_id = ?').all(result.session_id)).toEqual([{ id: turn!.messageId }]);
    expect(fixture.sqlite.prepare('SELECT id FROM messages WHERE session_id = ?').all(result.session_id)).toEqual([{ id: turn!.messageId }]);
    expect(mocks.lifeStart).not.toHaveBeenCalled();
    // one channel only: the same delegation must not also sit in the outbox and be delivered twice
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  it('rejects a blank local prompt before creating a child', async () => {
    await expect(runSessionAction(context, { action: 'spawn', prompt: '   ' })).rejects.toThrow('prompt is required');
    expect(childRows()).toEqual([]);
  });

  it('rejects a stale caller workspace before creating a child', async () => {
    await expect(runSessionAction({ ...context, workspaceId: 'workspace-2' }, {
      action: 'spawn', prompt: 'inspect',
    })).rejects.toThrow('current session workspace is not ready');
    expect(childRows()).toEqual([]);
  });

  describe('a child born in a group works in one of its folders', () => {
    beforeEach(() => groupMounts());

    it('asks the group as the agent starting a child, and starts nothing unless the sandbox rule allows it', async () => {
      mocks.localAgentForSession.mockResolvedValue({ gugu_user_id: 'caller-agent' });
      mocks.newAgentPolicy.mockResolvedValue('confirm');
      await expect(runSessionAction(context, { action: 'spawn', prompt: 'inspect', chat_id: 'chat-7' }))
        .rejects.toThrow('invite_confirmation_required');
      expect(mocks.newAgentPolicy).toHaveBeenCalledExactlyOnceWith('chat-7', 'caller-agent');
      expect(childRows()).toEqual([]);
    });

    it('takes the caller\'s folder when the group has it, among others', async () => {
      mocks.groupFolders.mockResolvedValue(['/other', '/repo/ws-1/']);
      const child = await runSessionAction(context, { action: 'spawn', prompt: 'inspect', chat_id: 'chat-7' }) as { session_id: string };
      expect(mocks.groupFolders).toHaveBeenCalledWith('chat-7');
      expect(workspaceOf(child.session_id)).toBe('workspace-1');
    });

    it('takes the group\'s only folder when the caller works elsewhere', async () => {
      project2Root();
      mocks.groupFolders.mockResolvedValue(['/other']);
      const child = await runSessionAction(context, { action: 'spawn', prompt: 'inspect', chat_id: 'chat-7' }) as { session_id: string };
      expect(mocks.resolveProjectWorkspace).toHaveBeenCalledWith({ projectPath: '/other' });
      expect(workspaceOf(child.session_id)).toBe('workspace-p2');
    });

    it('takes a folder inside one of the group\'s, named or the caller\'s own', async () => {
      project2Root();
      mocks.groupFolders.mockResolvedValue(['/work', '/repo']);
      const named = await runSessionAction(context, { action: 'spawn', prompt: 'inspect', chat_id: 'chat-7', cwd: '/work/lanes/a' }) as { session_id: string };
      expect(mocks.resolveProjectWorkspace).toHaveBeenCalledWith({ projectPath: '/work/lanes/a' });
      expect(workspaceOf(named.session_id)).toBe('workspace-p2');
      const own = await runSessionAction(context, { action: 'spawn', prompt: 'inspect', chat_id: 'chat-7' }) as { session_id: string };
      expect(workspaceOf(own.session_id)).toBe('workspace-1');
    });

    it.each(['/elsewhere', '/repo/ws-10', '/repo/ws-1/../ws-2', '/repo'])('refuses %s, outside the group\'s folders, saying only how to get into them', async (cwd) => {
      mocks.groupFolders.mockResolvedValue(['/repo/ws-1']);
      const refused = runSessionAction(context, { action: 'spawn', prompt: 'inspect', chat_id: 'chat-7', cwd });
      await expect(refused).rejects.toThrow(`cwd ${cwd} is not in any of group chat-7's folders on this machine ("/repo/ws-1"); pick one of them or a folder inside, or mount one with group_folder_add`);
      await expect(refused).rejects.not.toThrow('not_in_any_chat');
      expect(childRows()).toEqual([]);
    });

    it('refuses a group with no folder here instead of the task workspace', async () => {
      mocks.groupFolders.mockResolvedValue([]);
      await expect(runSessionAction(context, { action: 'spawn', prompt: 'inspect', chat_id: 'chat-7' }))
        .rejects.toThrow(/group chat-7 has no folder on this machine.*group_folder_add \([^)]*\)$/);
      expect(childRows()).toEqual([]);
    });

    it('asks for a cwd when the group has several folders and the caller works in none', async () => {
      mocks.groupFolders.mockResolvedValue(['/a', '/b']);
      await expect(runSessionAction(context, { action: 'spawn', prompt: 'inspect', chat_id: 'chat-7' }))
        .rejects.toThrow('group chat-7 has 2 folders on this machine; pass cwd in one of "/a", "/b"');
      expect(childRows()).toEqual([]);
    });

    describe('and a sandboxed caller\'s child in the caller\'s own folder, nowhere else', () => {
      const launch = {};
      beforeEach(() => {
        project2Root();
        recordSessionSandbox('caller', { write: ['/repo/ws-1'] } as never, launch);
      });
      afterEach(() => recordSessionSandbox('caller', 'open', launch));

      it.each([
        ['another group, no cwd', ['/other'], { chat_id: 'chat-8', parent_session_id: null }],
        ['another group, naming its folder', ['/other', '/repo/ws-1'], { chat_id: 'chat-8', parent_session_id: null, cwd: '/other' }],
        ['a folder inside its own', ['/repo/ws-1'], { chat_id: 'chat-7', cwd: '/repo/ws-1/sub' }],
        ['no cwd, a group without its folder', ['/other'], {}],
        ['under a session that lives in another group', ['/other'], { parent_session_id: 'elsewhere' }],
      ])('refuses %s', async (_what, folders, ask) => {
        insertSession('elsewhere', { birthChatId: 'chat-8' });
        mocks.groupFolders.mockResolvedValue(folders);
        const before = childRows();
        await expect(runSessionAction(context, { action: 'spawn', prompt: 'inspect', ...ask })).rejects.toThrow('只能在它自己的文件夹里');
        expect(childRows()).toEqual(before);
      });

      it.each([
        ['no cwd', ['/other', '/repo/ws-1'], {}],
        ['naming its own folder', ['/repo/ws-1'], { cwd: '/repo/ws-1' }],
        ['another group that has its folder', ['/other', '/repo/ws-1'], { chat_id: 'chat-8', parent_session_id: null }],
        ['under another session whose group has its folder', ['/repo/ws-1'], { parent_session_id: 'elsewhere' }],
      ])('starts one with %s', async (_what, folders, ask) => {
        insertSession('elsewhere', { birthChatId: 'chat-8' });
        mocks.groupFolders.mockResolvedValue(folders);
        const child = await runSessionAction(context, { action: 'spawn', prompt: 'inspect', ...ask }) as { session_id: string };
        expect(workspaceOf(child.session_id)).toBe('workspace-1');
      });

      // Whether it runs in the sandbox is in its row, decided when it is made (`sandboxAtBirth`).
      describe('in the sandbox too', () => {
        beforeEach(() => {
          insertSession('elsewhere', { birthChatId: 'chat-8' });
          fixture.sqlite.exec(`UPDATE sessions SET config = json_set(config, '$.sandbox', json('true')) WHERE id = 'caller'`);
          mocks.groupFolders.mockResolvedValue(['/repo/ws-1']);
        });
        const spawn = (ask: object) => runSessionAction(context, { action: 'spawn', prompt: 'inspect', ...ask }) as Promise<{ session_id: string }>;

        it('the sandbox rule has nothing to say: the group is not asked, whatever it would answer', async () => {
          mocks.newAgentPolicy.mockResolvedValue('confirm');
          await spawn({});
          expect(mocks.newAgentPolicy).not.toHaveBeenCalled();
        });

        it.each([
          ['nothing said', {}],
          ['another harness', { harness: 'claude' }],
          ['another parent', { parent_session_id: 'elsewhere' }],
          ['no parent', { parent_session_id: null, chat_id: 'chat-8' }],
          ['another harness under another parent', { harness: 'claude', parent_session_id: 'elsewhere' }],
        ])('with %s', async (_what, ask) => {
          const { session_id } = await spawn(ask);
          expect(fixture.sqlite.prepare(`SELECT json_extract(config, '$.sandbox') AS sandbox FROM sessions WHERE id = ?`).get(session_id)).toEqual({ sandbox: 1 });
        });

        it.each([
          ['to stay out of it', { sandbox: false }, '它开的会话也必须开'],
          ['to stay out of it, under another parent', { sandbox: false, parent_session_id: 'elsewhere' }, '它开的会话也必须开'],
          ['a terminal', { transport: 'pty' }, '终端还不支持隔离运行'],
        ])('and none when it asks for %s', async (_what, ask, why) => {
          const before = childRows();
          await expect(spawn(ask)).rejects.toThrow(why);
          expect(childRows()).toEqual(before);
        });
      });
    });
  });

  // owner 12-04: an Agent born outside a chat has its folder on its private chat — the directory it works in.
  it('a session born in no chat gives its private chat its folder; one living in a chat (or under one) gives none', async () => {
    // session_spawn no longer makes one (spawnTreeHome); one made before 12-11, or by an App, still has its folder.
    insertSession('loose');
    await expect(sessionPrivateFolder('loose')).resolves.toBe('/repo/ws-1');
    const born = await runSessionAction(context, { action: 'spawn', prompt: 'inspect', chat_id: 'chat-7' }) as { session_id: string };
    await expect(sessionPrivateFolder(born.session_id)).resolves.toBeNull();
    // A child of the one born in the chat lives there too (agentFolderChat): no folder of its own.
    const under = await runSessionAction(context, { action: 'spawn', prompt: 'inspect', parent_session_id: born.session_id }) as { session_id: string };
    expect(fixture.sqlite.prepare('SELECT parent_session_id FROM sessions WHERE id = ?').get(under.session_id)).toEqual({ parent_session_id: born.session_id });
    await expect(sessionPrivateFolder(under.session_id)).resolves.toBeNull();
    await expect(sessionPrivateFolder('no-such-session')).resolves.toBeNull();
  });

  // GUYI-AI/gugu-dev#2550: the engine starts while the chat answers; a refusal takes the whole creation back.
  it('a child its chat refuses fails the spawn with the chat\'s reason and leaves no session behind', async () => {
    groupMounts();
    setEmdashIdentityProvisioner(async () => ({
      guguAgentUserId: 'born-agent', chatId: '',
      admission: Promise.reject(new Error('provision_agent_in_chat failed (400): member_limit_reached')),
    }));
    await expect(runSessionAction(context, { action: 'spawn', prompt: 'inspect', chat_id: 'chat-7' }))
      .rejects.toThrow('provision_agent_in_chat failed (400): member_limit_reached');
    expect(childRows()).toEqual([]);
  });

  it('records a local child born in a named chat as a task seat', async () => {
    groupMounts();
    const child = await runSessionAction(context, { action: 'spawn', prompt: 'inspect', chat_id: 'chat-7' }) as { session_id: string };
    await expect(sessionBirthGroup(child.session_id)).resolves.toEqual({ chatId: 'chat-7', asTask: true });
    expect(admittedTurns(child.session_id)).toHaveLength(1);
  });

  // #4566 —— owner 真机 0/4:四个 child 全部私发 parent,群里一条没有。回执里这一格正好落在「怎么跟新 child 说话」的
  // 决定点上,而且是机器可读的。所以判据读的是这一格:child 生在哪个群(chat_id)⇒ 回执指向那个群。
  it('routes the spawn receipt to the chat the child is born in', async () => {
    groupMounts();
    const result = (await runSessionAction(context, {
      action: 'spawn',
      prompt: 'Implement the parser.',
      parent_session_id: null,
      chat_id: 'group-chat-1',
    })) as { session_id: string; chat_id: string | null; message_route?: unknown };

    expect(result.chat_id).toBe('group-chat-1');
    expect(result.message_route).toEqual({
      tool: 'message_send',
      chat_id: 'group-chat-1',
      // 收件人必须在场。群里无寻址的发言唤不醒任何人(`agentInboxReader` 的广播分支要求发信人不是
      // agent),所以只给 chat_id 的路由是「发成功了、没人醒」—— 比原来那条点对点更糟(它至少响亮)。
      // 用 child 的 typed session 地址:它的 user id 要到自己 session start 才铸出来,而 spawn 不等那一步。
      to_user_ids: [`session:${result.session_id}`],
    });
  });

  it('spawns into a named cwd at its root — the task page new-task pick — still under the caller, point-to-point', async () => {
    project2Root();

    const result = (await runSessionAction(context, {
      action: 'spawn',
      prompt: 'Look at the other repo.',
      cwd: '/other',
    })) as { session_id: string; parent_session_id: string | null; message_route?: unknown };

    expect(mocks.resolveProjectWorkspace).toHaveBeenCalledWith({ projectPath: '/other' });
    const [child] = childRows();
    expect(child).toEqual(expect.objectContaining({ id: result.session_id, parent_session_id: 'caller', spawned_by_session_id: 'caller' }));
    expect(child!.workspace_id).toBe('workspace-p2');
    expect(fixture.sqlite.prepare('SELECT project_id FROM sessions WHERE id = ?').get(result.session_id))
      .toEqual({ project_id: 'project-2' });
    expect(result.parent_session_id).toBe('caller');
    // 没点名 chat_id:生在调用方那棵树的群里(spawnTreeHome),回执指向那个群。
    expect(result.message_route).toEqual({ tool: 'message_send', chat_id: 'chat-7', to_user_ids: [`session:${result.session_id}`] });
  });

  it('delivers a serve/attach TUI first turn over router, not baked into argv', async () => {
    const result = (await runSessionAction(context, {
      action: 'spawn',
      prompt: 'Run the MiMo Code first turn.',
      harness: 'mimocode',
      transport: 'pty',
    })) as { session_id: string };

    // attach 的 argv 是 `attach <url> --session <id>`,没有 prompt 槽:
    // 首轮不烤进 spawn argv,而是与后续消息一样走 router 的 session-direct 投递。
    await vi.waitFor(() => expect(mocks.ptyStartSession).toHaveBeenCalledTimes(1));

    // 首轮经 session-direct 排进 session-life 的队列,不是 argv 快捷路径的 recordDelivered。
    expect(mocks.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
      projectId: 'project-1',
      sessionId: result.session_id,
      kind: 'session-direct',
      text: expect.stringContaining('Run the MiMo Code first turn.'),
    }));

    const row = fixture.sqlite
      .prepare('SELECT config FROM sessions WHERE id = ?')
      .get(result.session_id) as { config: string };
    const config = JSON.parse(row.config) as { initialPrompt?: string; firstUtterance?: string };
    // 首轮不烤进 argv ⇒ config 不持久化 initialPrompt;首句由 origin.firstUtterance 说出来。
    expect(config.initialPrompt).toBeUndefined();
    expect(config).toMatchObject({ firstUtterance: 'Run the MiMo Code first turn.' });
  });

  it('keeps the spawn source in both the ACP first turn and the child configuration', async () => {
    const source = 'gugu-chat://00000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002';
    await runSessionAction(context, {
      action: 'spawn',
      prompt: 'Inspect the request.',
      source_link: source,
    });

    expect(childRows()).toHaveLength(1);
    const sessionId = childRows()[0]!.id;
    const row = fixture.sqlite.prepare('SELECT config FROM sessions WHERE id = ?').get(sessionId) as { config: string };
    expect(JSON.parse(row.config)).toMatchObject({
      activitySourceLinks: [source],
      firstUtterance: `Source: [original request](${source})\n\nInspect the request.`,
    });
    expect(admittedTurns(sessionId)).toEqual([
      expect.objectContaining({ text: expect.stringContaining(`[original request](${source})`) }),
    ]);
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  it('inherits an active ACP source for spawn but never replaces an explicit source', async () => {
    const activity = await import('./session-activity-source');
    const inherited = 'gugu-chat://00000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002';
    const explicit = 'gugu-chat://00000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000003';
    const read = vi.spyOn(activity, 'readCurrentActivitySource').mockResolvedValue(inherited);
    try {
      await runSessionAction(context, { action: 'spawn', prompt: 'See the inherited request.' });
      expect(lastAcpDelegationEnvelope()).toContain(inherited);
      await runSessionAction(context, { action: 'spawn', prompt: 'See the explicit request.', source_link: explicit });
      expect(lastAcpDelegationEnvelope()).toContain(explicit);
      expect(lastAcpDelegationEnvelope()).not.toContain(inherited);
      expect(read).toHaveBeenCalledExactlyOnceWith('caller');
    } finally {
      read.mockRestore();
    }
  });

  it('reads no active source for a session that is not up: it has no running turn', async () => {
    const activity = await import('./session-activity-source');
    const read = vi.spyOn(activity, 'readCurrentActivitySource').mockRejectedValue(new Error('no instance for this key'));
    insertSession('spawner');
    mocks.lifeKinds = { caller: 'failed' };
    try {
      await expect(runSessionAction(context, { action: 'message', session_ids: ['spawner'], text: 'I did not start.' })).resolves.toMatchObject({ recipients: [{ to: 'session:spawner' }] });
      expect(read).not.toHaveBeenCalled();
    } finally { read.mockRestore(); }
  });

  it('checks cancellation again after reading an inherited source and before dispatching spawn', async () => {
    const activity = await import('./session-activity-source');
    const controller = new AbortController();
    const failure = new Error('cancelled while reading the active source');
    const read = vi.spyOn(activity, 'readCurrentActivitySource').mockImplementationOnce(async () => {
      controller.abort(failure);
      return undefined;
    });
    try {
      await expect(runSessionAction(context, { action: 'spawn', prompt: 'Do not start.' }, controller.signal)).rejects.toBe(failure);
      expect(read).toHaveBeenCalledExactlyOnceWith('caller');
      expect(childRows()).toEqual([]);
      expectNothingStarted();
    } finally {
      read.mockRestore();
    }
  });

  it('never fills a question source from the running turn', async () => {
    const activity = await import('./session-activity-source');
    const read = vi.spyOn(activity, 'readCurrentActivitySource').mockResolvedValue(
      'gugu-chat://00000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002');
    try {
      // The empty list is refused by the ask itself; all that matters is that no turn was read on the way there.
      await expect(runSessionAction(context, { action: 'ask_user', questions: [] })).rejects.toThrow('distinct options');
      expect(read).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
    }
  });

  it('validates an explicit question source before asking the person', async () => {
    await expect(runSessionAction(context, {
      action: 'ask_user', questions: [], source_link: 'gugu-chat://00000000-0000-4000-8000-000000000001',
    })).rejects.toThrow('Invalid question source');
    expect(mocks.emit).not.toHaveBeenCalled();
  });

  it('rejects a spawn source without a message before writing a child', async () => {
    await expect(runSessionAction(context, {
      action: 'spawn',
      prompt: 'Inspect the request.',
      source_link: 'gugu-chat://00000000-0000-4000-8000-000000000001',
    })).rejects.toThrow('source_link requires a message reference');

    expect(childRows()).toEqual([]);
    expect(mocks.ensureSessionMounted).not.toHaveBeenCalled();
    expectNothingStarted();
  });

  it('takes a terminal child back whole when its first turn cannot be queued, before starting the engine', async () => {
    const failure = new Error('could not queue the first turn');
    mocks.sendMessage.mockRejectedValueOnce(failure);

    await expect(runSessionAction(context, {
      action: 'spawn', harness: 'mimocode', transport: 'pty', prompt: 'Queue the first turn.',
    })).rejects.toBe(failure);

    expect(childRows()).toEqual([]);
    expect(mocks.ptyStartSession).not.toHaveBeenCalled();
    expectNothingStarted();
  });

  // A child is created by the steps a person's new session goes through (createSession.ts → launch-created-session.ts).
  describe('a child is created as a person\'s new session is', () => {
    const spawn = (options: Record<string, unknown> = {}) =>
      runSessionAction(context, { action: 'spawn', prompt: 'Do it.', ...options }) as Promise<{ session_id: string; status: string; start_failure?: string }>;
    const configOf = (id: string) => JSON.parse((fixture.sqlite.prepare('SELECT config FROM sessions WHERE id = ?').get(id) as { config: string }).config);

    it.each(['acp', 'pty'] as const)('carries the library MCP servers that are on by default (%s)', async (transport) => {
      mocks.libraryMcp = [{ name: 'notion', enabledByDefault: true }, { name: 'figma', enabledByDefault: false }];
      expect(configOf((await spawn({ transport })).session_id)).toMatchObject({ libraryMcp: ['notion'], permissionMode: 'full-access' });
    });

    it('a terminal child\'s first start opens a new engine session, its first turn queued ahead of what is sent next', async () => {
      mocks.sendMessage.mockImplementation(async (input: { sessionId: string; clientMessageId: string; text: string }) => {
        mocks.lifeEnqueue({ sessionId: input.sessionId, messageId: input.clientMessageId, text: input.text, kind: 'session-direct' });
        return { id: input.clientMessageId, status: 'queued' };
      });
      const { session_id } = await spawn({ transport: 'pty', harness: 'claude' });
      await runSessionAction(context, { action: 'message', session_ids: [session_id], text: 'And then this.' });
      expect(admittedTurns(session_id).map((turn) => turn.text)).toEqual([expect.stringContaining('Do it.'), expect.stringContaining('And then this.')]);
      await vi.waitFor(() => expect(mocks.ptyStartSession).toHaveBeenCalledExactlyOnceWith(session_id));
      mount(session_id);
      const { spawnPtySession } = await import('./hydrateSession');
      const resuming = async () => {
        mocks.ptyStartSession.mockClear();
        await spawnPtySession('project-1', session_id);
        return mocks.ptyStartSession.mock.calls[0]![2];
      };
      expect(await resuming()).toBe(false);
      expect(await resuming()).toBe(true);
    });

    it('a terminal child whose engine does not start stays, and is read with the reason', async () => {
      mocks.ptyStartSession.mockRejectedValueOnce(new Error('claude exited with 127'));
      const { session_id } = await spawn({ transport: 'pty', harness: 'claude' });
      await vi.waitFor(() => expect(readStartFailure(session_id)).toBe('session_start_failed'));
      expect(fixture.sqlite.prepare('SELECT archived_at FROM sessions WHERE id = ?').get(session_id)).toEqual({ archived_at: null });
      mocks.lifeKinds = { [session_id]: 'failed' };
      mocks.lifeStartFailures = { [session_id]: 'claude exited with 127' };
      await expect(runSessionAction(context, { action: 'get', session_id })).resolves.toMatchObject({ status: 'error', start_failure: 'claude exited with 127' });
    });

    it('a start that already failed when spawn answers is in the answer, beside the child\'s id', async () => {
      mocks.lifeEnqueue.mockImplementationOnce((input) => {
        mocks.lifeKinds = { [input.sessionId]: 'failed' };
        mocks.lifeStartFailures = { [input.sessionId]: 'The folder /repo/ws-1 is missing' };
        return enqueuePending(input as Parameters<typeof enqueuePending>[0]);
      });
      const answer = await spawn({ transport: 'acp' });
      expect(answer).toMatchObject({ status: 'error', start_failure: 'The folder /repo/ws-1 is missing' });
      expect(childRows().map((child) => child.id)).toEqual([answer.session_id]);
    });

    it('a start nobody waits for that fails after the database closed raises nothing', async () => {
      let fail!: (error: Error) => void;
      mocks.ptyStartSession.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
      await spawn({ transport: 'pty', harness: 'codex' });
      await vi.waitFor(() => expect(mocks.ptyStartSession).toHaveBeenCalled());
      const open = mocks.db;
      mocks.db = undefined;
      try {
        fail(new Error('codex exited with 127'));
        // An unhandled rejection fails the run; give it the turns it needs to happen here.
        await new Promise((resolve) => setTimeout(resolve, 100));
      } finally { mocks.db = open; }
    });

    it.each(['acp', 'pty'] as const)('its spawner is told, once and with the reason, that a child did not start (%s)', async (transport) => {
      const { session_id } = await spawn({ transport, harness: 'claude' });
      const [first] = transport === 'acp' ? admittedTurns(session_id) : [];
      const queued = first ?? { messageId: mocks.sendMessage.mock.calls[0]![0].clientMessageId, text: mocks.sendMessage.mock.calls[0]![0].text };
      const tell = vi.fn(async () => {});
      setSessionLifeSourceHost({ tellSpawner: tell } as unknown as Parameters<typeof setSessionLifeSourceHost>[0]);
      try {
        // What session-life reports when a start fails: the rows still queued, and why.
        await sessionLifeSources.reportFailure([{ sessionId: session_id, kind: 'session-direct', state: 'queued', message: { id: queued.messageId, text: queued.text }, sources: [] }] as never,
          { name: 'Error', message: 'claude exited with 127' });
        await vi.waitFor(() => expect(tell).toHaveBeenCalledExactlyOnceWith(
          { sessionId: session_id, projectId: 'project-1', workspaceId: 'workspace-1' }, 'caller', expect.stringContaining('did not start: claude exited with 127')));
      } finally { setSessionLifeSourceHost(null); }
    });

    it('its spawner is told once until it starts, whatever is sent or retried meanwhile, and each message then runs once', async () => {
      const { SessionLife } = await vi.importActual<typeof import('./session-life')>('./session-life');
      const { lifeStore } = await import('./session-pending');
      const { noopLogger } = await import('@gugu/session-shared/logger');
      type Adapter = import('./session-life-adapter').LegAdapter;
      const { tellSpawnerOfFailedStart } = await import('./orchestration/spawn-start-failure');
      const tell = vi.fn(async (_from: unknown, _spawner: string, _text: string) => {});
      const reports: Promise<void>[] = [];
      let missing = true;
      const starts = vi.fn();
      const dispatch = vi.fn<Adapter['dispatch']>(async () => ({ result: 'accepted', nativeReceiptId: null }));
      const adapter = { leg: 'acp', timing: 'next-tool-call', dispatch, teardown: async () => {}, onExit: () => () => {}, onAgent: () => () => {},
        run: async (at: string, _have: unknown, ctx: { gen: number }) => {
          if (at === 'process') { starts(); if (missing) throw new Error('claude exited with 127'); }
          return at === 'identity' ? { kind: 'bound', agentUserId: 'agent' } : { at, gen: ctx.gen, timing: 'next-tool-call', noIdleSignal: true };
        } } as unknown as Adapter;
      const owner = new SessionLife({ logger: noopLogger, sessions: () => [], store: () => lifeStore, adapter: () => adapter,
        forks: () => [], parentOf: () => null, ownedBy: async () => true, markRead: async () => {}, letGo: async () => {},
        reportFailure: async (rows, cause) => { reports.push(tellSpawnerOfFailedStart(rows, cause, tell)); }, publish: () => {}, removed: () => {}, failed: vi.fn(), now: Date.now });
      mocks.lifeEnqueue.mockImplementation((input) => owner.enqueue(input as Parameters<typeof owner.enqueue>[0]));
      mocks.sendMessage.mockImplementation(async (input: { sessionId: string; clientMessageId: string; text: string }) => {
        mocks.lifeEnqueue({ sessionId: input.sessionId, messageId: input.clientMessageId, text: input.text, kind: 'session-direct' });
        return { id: input.clientMessageId, status: 'queued' };
      });
      const failedAfter = async (id: string, count: number) => {
        await vi.waitFor(() => expect(starts).toHaveBeenCalledTimes(count));
        await owner.quiescent(id);
        expect(owner.read(id).kind).toBe('failed');
        await Promise.all(reports);
      };
      await owner.signIn('owner');
      const { session_id } = await spawn({ transport: 'acp', harness: 'claude' });
      await failedAfter(session_id, 1);
      expect(tell.mock.calls.map(([, spawner, text]) => [spawner, text])).toEqual([['caller', expect.stringContaining('did not start: claude exited with 127')]]);
      await runSessionAction(context, { action: 'message', session_ids: [session_id], text: 'Try again.' });
      await failedAfter(session_id, 2);
      owner.start(session_id, 'user-open');
      await failedAfter(session_id, 3);
      expect(reports).toHaveLength(2);
      expect(tell).toHaveBeenCalledOnce();
      missing = false;
      owner.start(session_id, 'user-open');
      await vi.waitFor(() => expect(dispatch.mock.calls.map(([, row]) => row.message.text)).toEqual([expect.stringContaining('Do it.'), expect.stringContaining('Try again.')]));
      expect(tell).toHaveBeenCalledOnce();
    });

    it.each([
      ['archived', `archived_at = '2026-12-25T00:00:00.000Z'`, 0],
      ['stopped by a person', `life_hold = '{"reason":"user-stop","barrier":null}'`, 1],
    ])('a spawner %s is not started by a child that did not start', async (_state, change, kept) => {
      const { session_id } = await spawn({ transport: 'acp' });
      const { tellSpawnerOfFailedStart } = await import('./orchestration/spawn-start-failure');
      const { lifeStore } = await import('./session-pending');
      fixture.sqlite.exec(`UPDATE sessions SET ${change} WHERE id = 'caller'`);
      mocks.sendMessage.mockClear();
      await tellSpawnerOfFailedStart(lifeStore.unaccepted(session_id), { name: 'Error', message: 'claude exited with 127' },
        async (from, spawnerId, text, delivery) => { await runSessionAction(from, { action: 'message', session_ids: [spawnerId], text, delivery }); });
      expect(mocks.sendMessage).not.toHaveBeenCalled();
      expect(admittedTurns('caller')).toEqual([]);
      expect(fixture.sqlite.prepare(`SELECT count(*) FROM messages WHERE session_id = 'caller' AND json_extract(metadata, '$.state') = 'deferred'
        AND content LIKE '%did not start: claude exited with 127%'`).pluck().get()).toBe(kept);
    });

    it('a creation taken back tells its spawner with the error alone', async () => {
      const tell = vi.fn(async () => {});
      setSessionLifeSourceHost({ tellSpawner: tell } as unknown as Parameters<typeof setSessionLifeSourceHost>[0]);
      setEmdashIdentityProvisioner(async () => ({ guguAgentUserId: 'born-agent', chatId: '', admission: Promise.reject(new Error('member_limit_reached')) }));
      let reported: Promise<void> | undefined;
      mocks.lifeEnqueue.mockImplementationOnce((input) => {
        reported = sessionLifeSources.reportFailure([{ sessionId: input.sessionId, kind: 'session-direct', state: 'queued', message: { id: input.messageId, text: input.text }, sources: [] }] as never, { name: 'Error', message: 'x' });
        return enqueuePending(input as Parameters<typeof enqueuePending>[0]);
      });
      try {
        await expect(spawn({ transport: 'acp' })).rejects.toThrow('member_limit_reached');
        await reported;
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(tell).not.toHaveBeenCalled();
      } finally { setSessionLifeSourceHost(null); }
    });

    it('answers while the start is still binding its identity', async () => {
      mocks.lifeStartIdentity.mockReturnValueOnce(new Promise(() => {}));
      const { session_id } = await spawn({ transport: 'acp' });
      expect(admittedTurns(session_id)).toHaveLength(1);
    });

    // An assistant's own directory and an old worktree are workspaces no project lists as its folder.
    it('works in its caller\'s own folder even when that is no folder of the project, registering nothing', async () => {
      fixture.sqlite.exec(`UPDATE projects SET repository_workspace_id = 'workspace-2' WHERE id = 'project-1'`);
      const { session_id } = await spawn();
      expect(fixture.sqlite.prepare('SELECT project_id, workspace_id FROM sessions WHERE id = ?').get(session_id)).toEqual({ project_id: 'project-1', workspace_id: 'workspace-1' });
      expect(mocks.resolveProjectWorkspace).not.toHaveBeenCalled();
      expect(fixture.sqlite.prepare('SELECT count(*) AS n FROM projects').get()).toEqual({ n: 2 });
    });
  });

  it('a child of a caller on an added model runs through the same connection', async () => {
    fixture.sqlite.prepare("UPDATE sessions SET config = json_set(coalesce(config, '{}'), '$.model', 'custom:45385f99-92fe-4a6f-b0a4-3f447e1bc1e7:demo-model') WHERE id = 'caller'").run();

    const { session_id } = (await runSessionAction(context, { action: 'spawn', prompt: 'Sort the inbox.' })) as { session_id: string };

    const row = fixture.sqlite.prepare('SELECT config FROM sessions WHERE id = ?').get(session_id) as { config: string };
    expect(JSON.parse(row.config)).toMatchObject({ model: 'custom:45385f99-92fe-4a6f-b0a4-3f447e1bc1e7:demo-model' });
  });

  it('uses an explicit harness and native model, clearing the caller platform decision', async () => {
    await recordSessionPlatformModel('caller', { modelId: 'gpt-5.6-luna' });

    const result = (await runSessionAction(context, {
      action: 'spawn',
      prompt: 'Use Claude for this task.',
      harness: 'claude',
      model: 'claude-sonnet-test',
    })) as { session_id: string };

    const row = fixture.sqlite
      .prepare('SELECT provider, config FROM sessions WHERE id = ?')
      .get(result.session_id) as { provider: string; config: string };
    expect(row.provider).toBe('claude');
    expect(JSON.parse(row.config)).toMatchObject({ model: 'claude-sonnet-test' });
    await expect(sessionPlatformModel(result.session_id)).resolves.toBeNull();
  });

  // #7199 「这个 agent 开子 agent 不指定 harness 时用哪个」是 agent 自己的显式配置:配了就用它,没配才继承调用方。
  describe('the calling agent\'s default harness for sub-agents', () => {
    beforeEach(() => {
      mocks.localAgentForSession.mockImplementation(async (sessionId: string) =>
        sessionId === 'caller' ? { gugu_user_id: 'agent-assistant' } : null);
    });

    it('omitting harness spawns on the configured default, and list_harnesses says so', async () => {
      await recordChildHarnessDefault('agent-assistant', 'claude');

      const result = (await runSessionAction(context, { action: 'spawn', prompt: 'Sort the inbox.' })) as { session_id: string };

      const row = fixture.sqlite.prepare('SELECT provider FROM sessions WHERE id = ?').get(result.session_id) as { provider: string };
      expect(row.provider).toBe('claude');
      await expect(runSessionAction(context, { action: 'list_harnesses' })).resolves.toMatchObject({
        current_harness: 'codex',
        spawn_default_harness: 'claude',
      });
    });

    it('a named harness still wins over the configured default', async () => {
      await recordChildHarnessDefault('agent-assistant', 'claude');

      const result = (await runSessionAction(context, {
        action: 'spawn',
        prompt: 'Use OpenCode.',
        harness: 'opencode',
      })) as { session_id: string };

      const row = fixture.sqlite.prepare('SELECT provider FROM sessions WHERE id = ?').get(result.session_id) as { provider: string };
      expect(row.provider).toBe('opencode');
    });

    it('nothing configured: inherits the caller harness and its model, as before', async () => {
      await recordSessionPlatformModel('caller', { modelId: 'gpt-5.6-luna' });

      const result = (await runSessionAction(context, { action: 'spawn', prompt: 'Sort the inbox.' })) as { session_id: string };

      const row = fixture.sqlite.prepare('SELECT provider FROM sessions WHERE id = ?').get(result.session_id) as { provider: string };
      expect(row.provider).toBe('codex');
      await expect(runSessionAction(context, { action: 'list_harnesses' })).resolves.toMatchObject({
        current_harness: 'codex',
        spawn_default_harness: 'codex',
      });
    });
  });

  // #7199 云电脑上跑 Pi 的助理点名 claude 派子 agent、不给模型:子会话从前落成 Claude 自家账号(那台机器没登录)。
  it('names a harness without a model: keeps the caller platform model when that harness offers it', async () => {
    await recordSessionPlatformModel('caller', { modelId: 'deepseek-v4-pro' });
    mocks.listLocalPlatformModels.mockResolvedValue({
      models: [{ id: 'platform:deepseek-v4-pro', name: 'DeepSeek V4 Pro', source: 'gugu' }],
      meta: { available: true, reason: null },
    });

    const result = (await runSessionAction(context, {
      action: 'spawn',
      prompt: 'Write the weekly report.',
      harness: 'claude',
    })) as { session_id: string };

    expect(mocks.listLocalPlatformModels).toHaveBeenCalledWith('claude', 'acp');
    await expect(sessionPlatformModel(result.session_id)).resolves.toEqual({ modelId: 'deepseek-v4-pro' });
  });

  it('names a harness without a model: that harness default when it does not offer the caller platform model', async () => {
    await recordSessionPlatformModel('caller', { modelId: 'deepseek-v4-pro' });

    const result = (await runSessionAction(context, {
      action: 'spawn',
      prompt: 'Write the weekly report.',
      harness: 'claude',
    })) as { session_id: string };

    await expect(sessionPlatformModel(result.session_id)).resolves.toBeNull();
  });

  it('names a harness without a model: does not carry a platform model that needs a membership there', async () => {
    await recordSessionPlatformModel('caller', { modelId: 'deepseek-v4-pro' });
    mocks.listLocalPlatformModels.mockResolvedValue({
      models: [{ id: 'platform:deepseek-v4-pro', name: 'DeepSeek V4 Pro', source: 'gugu', requires_membership: true }],
      meta: { available: true, reason: null },
    });

    const result = (await runSessionAction(context, {
      action: 'spawn',
      prompt: 'Write the weekly report.',
      harness: 'claude',
    })) as { session_id: string };

    await expect(sessionPlatformModel(result.session_id)).resolves.toBeNull();
  });

  it('keeps a harness model when its bare id is also in the Gugu catalog', async () => {
    const modelId = 'gpt-5.6-terra';
    mocks.listLocalPlatformModels.mockResolvedValueOnce({
      models: [{
        id: `platform:${modelId}`,
        name: 'GPT-5.6 Terra',
        source: 'gugu',
      }],
      meta: { available: true },
    });
    mocks.listLocalModels.mockResolvedValueOnce({
      models: [
        { id: modelId, name: 'GPT-5.6 Terra', source: 'harness' },
        { id: `platform:${modelId}`, name: 'GPT-5.6 Terra', source: 'gugu' },
      ],
    });

    const result = (await runSessionAction(context, {
      action: 'spawn',
      prompt: 'Use my Codex account.',
      model: modelId,
    })) as { session_id: string; model: { source: string; id: string | null } };

    expect(result.model).toEqual({
      source: 'harness',
      id: modelId,
      spawn_model_id: modelId,
    });
    await expect(sessionPlatformModel(result.session_id)).resolves.toBeNull();
  });

  it('validates thinking before creating a local child and persists it through the existing effort field', async () => {
    mocks.resolveCreateEffort.mockResolvedValueOnce({ ok: true, value: 'native-level' });
    const result = await runSessionAction(context, { action: 'spawn', prompt: 'inspect', thinking: 'native-level' }) as { session_id: string };
    expect(mocks.resolveCreateEffort).toHaveBeenCalledWith({ harness: 'codex', sessionView: 'general', model: undefined, effort: 'native-level' });
    const row = fixture.sqlite.prepare('SELECT config FROM sessions WHERE id = ?').get(result.session_id) as { config: string };
    expect(JSON.parse(row.config)).toMatchObject({ effort: 'native-level' });
    expect(admittedTurns(result.session_id)).toHaveLength(1);
  });

  it('passes the advertised Persistent value through the child validator and into its config', async () => {
    const { resolveCreateEffort } = await vi.importActual<typeof import('../session-timeline/create-session')>('../session-timeline/create-session');
    const discovery = await import('../agents/session-discovery');
    const probe = vi.spyOn(discovery, 'probeHarnessCatalogState').mockResolvedValue({
      kind: 'ready', selected: 'future-native-model', models: [], selectedEffort: null,
      efforts: [{ id: 'persistent', name: 'Persistent' }],
    });
    mocks.resolveCreateEffort.mockImplementationOnce(resolveCreateEffort);
    try {
      const result = await runSessionAction(context, {
        action: 'spawn', prompt: 'inspect', model: 'future-native-model', thinking: 'persistent',
      }) as { session_id: string };
      const row = fixture.sqlite.prepare('SELECT config FROM sessions WHERE id = ?').get(result.session_id) as { config: string };
      expect(JSON.parse(row.config)).toMatchObject({ model: 'future-native-model', effort: 'persistent' });
    } finally {
      probe.mockRestore();
    }
  });

  it('rejects unsupported thinking without leaving a child row', async () => {
    mocks.resolveCreateEffort.mockResolvedValueOnce({ ok: false, error: { code: 'effort_rejected', message: 'native-model offers only native-level' } });
    await expect(runSessionAction(context, { action: 'spawn', prompt: 'inspect', thinking: 'unoffered' })).rejects.toThrow(/effort_rejected: native-model/);
    expect(childRows()).toEqual([]);
    expectNothingStarted();
  });

  it('refuses a harness the launch gate refuses before creating a child, with the gate\'s own words', async () => {
    const said = 'claude tui requires harness runtime 2.1.69 or newer; found 2.1.0. Update it, then retry.';
    mocks.assertLocalHarnessLaunchable.mockRejectedValueOnce(new Error(said));
    await expect(runSessionAction(context, {
      action: 'spawn',
      prompt: 'This should fail.',
      harness: 'claude',
      transport: 'pty',
    })).rejects.toThrow(said);
    expect(mocks.assertLocalHarnessLaunchable).toHaveBeenLastCalledWith('claude', 'pty');
    expect(childRows()).toEqual([]);
  });

  it('refuses a harness this machine lacks with the installed ones to use instead and how to install it', async () => {
    mocks.assertLocalHarnessLaunchable.mockRejectedValueOnce(new HarnessNotInstalledError('claude', 'claude', 'Could not resolve harness "claude" before spawn.'));
    const row = (id: string, name: string, spawnable: boolean) =>
      ({ id, name, description: '', status: spawnable ? 'available' : 'missing', version: null, surfaces: ['acp'], spawnable });
    mocks.listLocalHarnesses.mockResolvedValueOnce([row('codex', 'Codex', true), row('claude', 'Claude Code', false), row('pi', 'Pi', false)]);
    const refusal = runSessionAction(context, { action: 'spawn', prompt: 'This should fail.', harness: 'claude', transport: 'pty' });
    await expect(refusal).rejects.toThrow('claude not installed: Could not resolve harness "claude" before spawn.\n'
      + 'Installed here and spawnable instead: codex.\n'
      + 'session_spawn does not install harnesses: a person installs Claude Code on this machine in Gugu → Library → Agents → Claude Code → Install'
      + ' (a Gugu-managed download, usually a few minutes), then retries.');
    expect(childRows()).toEqual([]);
  });

  it('rejects an unknown harness before creating a child conversation', async () => {
    await expect(runSessionAction(context, {
      action: 'spawn',
      prompt: 'This should fail.',
      harness: 'does-not-exist',
    })).rejects.toThrow('Unknown agent provider: does-not-exist');
    expect(childRows()).toEqual([]);
  });

  // #4616 目录外的 `platform:` id 必须当场 fail loud、且**不落下会话行**。
  //
  // ⚠️ 这条**本来在 e2e 的第三回合**,而那里它是**不确定**的:它要求 agent 主动去发一个
  // 「明知会失败」的调用 —— CLEAN5/CLEAN6 它照做了,CLEAN7 它没做,判据于是超时红,
  // **红的是 agent 的顺从度,不是产品**。判据不该依赖 LLM 愿不愿意执行一条自毁指令。
  // ⇒ 挪到这一层:同一条产品行为,`runSessionAction` 直接调,确定性,还能顺带断言"没留下行"。
  it('rejects a platform model that is not in this harness+transport catalog, leaving no row', async () => {
    await expect(runSessionAction(context, {
      action: 'spawn',
      prompt: 'This model does not exist.',
      model: 'platform:definitely-not-a-real-gugu-model-4972',
    })).rejects.toThrow(/is not (in the Gugu model catalog|available) for .* on acp sessions/);
    // ❌ 拒绝必须发生在建行之前 —— 半条会话比一个干脆的拒绝更难查。
    expect(childRows()).toEqual([]);
  });

  // #7056 目录里有、但这个用户的会员档用不了:当场拒并说清,❌ 起一条签发那一步才失败的会话。
  it('rejects a platform model that needs a membership, leaving no row', async () => {
    mocks.listLocalPlatformModels.mockResolvedValueOnce({
      models: [{ id: 'platform:glm-5.3', requires_membership: true }],
      meta: { available: true, reason: null },
    });
    await expect(runSessionAction(context, {
      action: 'spawn',
      prompt: 'Members-only model.',
      model: 'platform:glm-5.3',
    })).rejects.toThrow(/'platform:glm-5\.3' is not available to this account/);
    expect(childRows()).toEqual([]);
  });

  // 反面:不带前缀的同一个名字**不走**平台校验,它是 harness 自家模型的取值空间
  // (`default` / `opus[1m]` 那类别名),由 harness 在启动时判定。少了这条,上面那条可能
  // 只是"凡是查不到的 model 都拒",而不是"platform: 前缀这一支才查目录"。
  it('does not run a bare model id through the Gugu catalog check', async () => {
    const child = await runSessionAction(context, {
      action: 'spawn',
      prompt: 'A harness-native alias the catalog knows nothing about.',
      model: 'definitely-not-a-real-gugu-model-4972',
    }) as { model: { source: string; id: string | null } };
    expect(child.model).toEqual({
      source: 'harness',
      id: 'definitely-not-a-real-gugu-model-4972',
      spawn_model_id: 'definitely-not-a-real-gugu-model-4972',
    });
  });

  // #4366 一个平台会话把它的模型写在哪：**不在** `sessions.model`。composer 选了咕咕的模型时
  // 那一列故意留空（模型由网关签发的 token 钉死，见 build-create-session-params），唯一说明模型的是那条
  // per-session 平台记录。所以「照抄 caller.model」对平台会话抄到的正好是空值。
  const CALLER_PLATFORM_MODEL = 'gpt-5.6-luna';

  it('inherits the caller platform model, the only fact a platform session states its model with', async () => {
    await recordSessionPlatformModel('caller', { modelId: CALLER_PLATFORM_MODEL });

    const result = (await runSessionAction(context, {
      action: 'spawn',
      prompt: '带上你的模型。',
    })) as { session_id: string };

    await expect(sessionPlatformModel(result.session_id)).resolves.toEqual({
      modelId: CALLER_PLATFORM_MODEL,
    });
  });

  // get projects starting from session-life's projection.
  it('projects starting through get while the provider startup is still pending', async () => {
    const child = (await runSessionAction(context, {
      action: 'spawn',
      prompt: 'Keep the stable id while starting.',
    })) as { session_id: string; status: string };

    mocks.lifeKinds = { [child.session_id]: 'starting' };
    await expect(runSessionAction(context, {
      action: 'get',
      session_id: child.session_id,
    })).resolves.toMatchObject({ session_id: child.session_id, status: 'starting' });
    mocks.lifeKinds = {};

    // 起动之后,没有活摘要的 ACP 子会话报状态写入者写下的那一句:带着首句出生即 working。
    mocks.summaries = {};
    await vi.waitFor(async () => {
      await expect(runSessionAction(context, {
        action: 'get',
        session_id: child.session_id,
      })).resolves.toMatchObject({ session_id: child.session_id, status: 'working', detail: 'running' });
    });
  });

  // spec session-graph:`title` 是这个 child 的名字(session-name.ts 的那一个名字)—— 显式给了就落在会话上,
  // 由 agent-provisioning 在 session start 当成它在通讯录里的显示名。
  it('records an explicit spawn title as the child agent name, and the engine default when none is given', async () => {
    const named = (await runSessionAction(context, {
      action: 'spawn',
      prompt: 'Implement the parser.',
      title: '小弟',
    })) as { session_id: string };
    const derived = (await runSessionAction(context, {
      action: 'spawn',
      prompt: 'Implement the parser.',
    })) as { session_id: string };

    expect(namedRow(named.session_id)).toEqual({ agentDisplayName: '小弟' });
    // 没显式给名字 ⇒ 创建时就拿引擎默认名(session-name.ts),❌ 绝不拿首轮那一整行提示词当人名。
    const unnamed = namedRow(derived.session_id);
    expect(unnamed.agentDisplayName).toMatch(/ \d+$/);
    expect(unnamed.agentDisplayName).not.toContain('Implement the parser');
  });

  // #4280 —— 发信人展示名只认**显式**命名过的那个(spec session-graph:命名即寻址名)。
  // 对照就是那行退化标题:它在同一列里与「显式给的」同形,拿它当人名会直接骗到读信封的那个 agent
  // (真机实测撞过:`from` 变成了「Call the session_spawn tool exactly once…」)。
  it('shows the explicit sender name and never the title derived from the first prompt line', async () => {
    fixture.sqlite.prepare(
      `UPDATE sessions SET config = ? WHERE id = 'caller'`,
    ).run(JSON.stringify({ version: '1', type: 'acp', agentDisplayName: '分析甲', birthChatId: 'chat-7' }));
    const child = (await runSessionAction(context, {
      action: 'spawn',
      prompt: 'delegated work',
    })) as { session_id: string };
    const envelope = lastAcpDelegationEnvelope();
    expect(child.session_id).toBeTruthy();
    expect(envelope).toContain('from="分析甲"');
    expect(envelope).not.toContain('session_spawn tool exactly once');
  });

  // #6335 —— 身份一时查不到、也没显式命名时,发信人退回这一家的名字,❌ 不留空让收信方只剩 session:<uuid>。
  it('names an unbound sender by its pending-bind name, the one name it was created with', async () => {
    await runSessionAction(context, { action: 'spawn', prompt: 'delegated work' });
    const envelope = lastAcpDelegationEnvelope();
    expect(envelope).toContain('from="Caller"');
  });

  it('returns live tab hygiene from the renderer acknowledgement for every target', async () => {
    const tabs = Array.from({ length: 5 }, (_, n) => ({ tab_id: `tab-${n}`, title: `Report ${n}`, kind: 'file', closable: true }));
    mocks.nextOpenFileResult = { success: true, tabs };
    mocks.installedExtensions = [{ manifest: { id: 'notes', contributes: { tabs: [{ name: 'board' }] } } }];
    for (const target of [{ path: 'data/report.csv' }, { url: 'https://example.com' }, { app_tab: 'notes.board' }]) {
      const result = await runSessionAction(context, { action: 'open_in_tab', ...target, intent: 'pinned' });
      expect(result).toMatchObject({ opened: true, tab_count: 5, tabs, note: expect.stringContaining('5 open tabs') });
    }
    mocks.nextOpenFileResult = { success: true, tabs: tabs.slice(0, 4) };
    const result = await runSessionAction(context, { action: 'open_in_tab', url: 'https://example.com', intent: 'preview' });
    expect(result).toMatchObject({ tab_count: 4 });
    expect(result).not.toHaveProperty('note');
  });

  it('opens whatever the browser pane can load in the owning task browser pane', async () => {
    await expect(runSessionAction(context, {
      action: 'open_in_tab',
      url: 'https://example.com/docs?q=1',
      intent: 'pinned',
    })).resolves.toEqual({
      opened: true,
      url: 'https://example.com/docs?q=1',
      intent: 'pinned',
    });

    expect(mocks.emit).toHaveBeenCalledWith(sessionOpenBrowserInPaneChannel, {
      requestId: expect.any(String),
      projectId: 'project-1',
      sessionId: 'caller',
      url: 'https://example.com/docs?q=1',
      intent: 'pinned',
    });
  });

  it('refuses what the pane cannot load, rather than a scheme list of its own', async () => {
    for (const url of ['gugu-ext://ext/page.html', 'javascript:alert(1)']) {
      await expect(runSessionAction(context, {
        action: 'open_in_tab',
        url,
        intent: 'preview',
      })).rejects.toThrow('unsupported-protocol');
    }
    // An agent names a target; it does not type into a search box.
    await expect(runSessionAction(context, {
      action: 'open_in_tab',
      url: 'some words that are not a url',
      intent: 'preview',
    })).rejects.toThrow('invalid-url');
  });

  it('reports which tab took the file instead of deciding it here', async () => {
    // 「用什么打开」住在 renderer 的解析层,人点和 agent 穿过同一个函数。宿主发的永远是
    // 同一个文件事件,再如实转述 renderer 报回来的结果 —— ❌ 不在这儿判一次。
    mocks.nextOpenFileResult = { success: true, openedWith: 'sheets.grid' };

    await expect(runSessionAction(context, {
      action: 'open_in_tab',
      path: 'data/report.csv',
      intent: 'preview',
    })).resolves.toEqual({
      opened: true,
      path: '/repo/ws-1/data/report.csv',
      opened_with: 'sheets.grid',
      intent: 'preview',
    });

    // A file event, not an extension event: this side names no tab kind at all.
    expect(mocks.emit).toHaveBeenCalledWith(sessionOpenFileInPaneChannel, {
      requestId: expect.any(String),
      projectId: 'project-1',
      sessionId: 'caller',
      path: '/repo/ws-1/data/report.csv',
      external: false,
      intent: 'preview',
    });
  });

  it('omits opened_with when the built-in editor took the file', async () => {
    // The counter-example to the test above: same call shape, nothing claimed it, and
    // the result must not invent an opener.
    mocks.nextOpenFileResult = { success: true, openedWith: null };

    await expect(runSessionAction(context, {
      action: 'open_in_tab',
      path: 'src/index.ts',
      intent: 'preview',
    })).resolves.toEqual({
      opened: true,
      path: '/repo/ws-1/src/index.ts',
      intent: 'preview',
    });
  });

  it('opens an installed extension tab, which installing alone never puts on screen', async () => {
    mocks.installedExtensions = [
      { manifest: { id: 'other-app', contributes: { tabs: [{ name: 'other-tab' }] } } },
      { manifest: { id: 'notes', contributes: { tabs: [{ name: 'board' }, { name: 'inbox' }] } } },
    ];

    await expect(runSessionAction(context, {
      action: 'open_in_tab',
      app_tab: 'notes.board',
      intent: 'pinned',
    })).resolves.toEqual({
      opened: true,
      app_tab: 'notes.board',
      intent: 'pinned',
    });

    expect(mocks.emit).toHaveBeenCalledWith(sessionOpenAppInPaneChannel, {
      requestId: expect.any(String),
      projectId: 'project-1',
      sessionId: 'caller',
      tabKind: 'notes.board',
      intent: 'pinned',
    });
  });

  it('refuses extension tabs that are unparseable, uninstalled, or not contributed', async () => {
    mocks.installedExtensions = [
      { manifest: { id: 'notes', contributes: { tabs: [{ name: 'board' }] } } },
    ];

    // Each of these would otherwise reach the pane as an unknown runtime kind and render
    // an unavailable tab — a tab that opened, so a reported success, showing nothing.
    await expect(runSessionAction(context, {
      action: 'open_in_tab',
      app_tab: 'board',
      intent: 'preview',
    })).rejects.toThrow('app_tab must be');
    await expect(runSessionAction(context, {
      action: 'open_in_tab',
      app_tab: 'ghost.board',
      intent: 'preview',
    })).rejects.toThrow('no installed App with id: ghost');
    await expect(runSessionAction(context, {
      action: 'open_in_tab',
      app_tab: 'notes.missing',
      intent: 'preview',
    })).rejects.toThrow('contributes no tab named: missing');

  });

  // 摩擦单 F105: a tab that opens files has no tab of its own (F95). Opened bare it was a page with no file — its App's
  // «not opened for a file» on screen — answered `opened: true` although the session closed it.
  it('refuses a tab that opens files, saying how to open the file instead, and opens nothing', async () => {
    mocks.installedExtensions = [
      {
        manifest: {
          id: 'store',
          contributes: { tabs: [{ name: 'main', opensFiles: { chat: ['.store.json'] } }, { name: 'todo', opensFiles: { session: ['TODO.md'] } }] },
        },
      },
    ];

    await expect(runSessionAction(context, {
      action: 'open_in_tab',
      app_tab: 'store.main',
      intent: 'pinned',
    })).rejects.toThrow("store.main opens files and has no tab of its own; open the file instead — a group's file: session_open_in_tab url=<its gugu-file:// link>");
    await expect(runSessionAction(context, {
      action: 'open_in_tab',
      app_tab: 'store.todo',
      intent: 'pinned',
    })).rejects.toThrow('a file of this session: session_open_in_tab path=<the file>');
    expect(mocks.emit).not.toHaveBeenCalledWith(sessionOpenAppInPaneChannel, expect.anything());
  });

  // 摩擦单 F122 (L10, F82): the agent asked to open TODO.md with its App — {path, app_tab} — and was refused
  // "requires exactly one of"; it got there on the third call. The pair is «open with X» now: X must claim the file.
  it('path with app_tab: opens the file with that App when it claims it, and says what it claims when not', async () => {
    mocks.installedExtensions = [
      { manifest: { id: 'kanban', contributes: { tabs: [{ name: 'board', opensFiles: { session: ['todo.md'] } }] } } },
    ];
    mocks.nextOpenFileResult = { success: true, openedWith: 'kanban.board' };
    await expect(runSessionAction(context, {
      action: 'open_in_tab',
      path: 'TODO.md',
      app_tab: 'kanban.board',
      intent: 'pinned',
    })).resolves.toEqual({ opened: true, path: '/repo/ws-1/TODO.md', opened_with: 'kanban.board', intent: 'pinned' });
    expect(mocks.emit).toHaveBeenCalledWith(sessionOpenFileInPaneChannel, expect.objectContaining({ path: '/repo/ws-1/TODO.md', tabKind: 'kanban.board' }));
    await expect(runSessionAction(context, {
      action: 'open_in_tab',
      path: 'notes.md',
      app_tab: 'kanban.board',
      intent: 'pinned',
    })).rejects.toThrow('kanban.board does not open this file: in a session it opens todo.md');
  });

  it('rejects missing files, directories, closed sessions, and unavailable workspaces before emitting', async () => {
    mocks.stat.mockResolvedValueOnce({
      success: false,
      error: { type: 'not-found', path: '/repo/ws-1/missing.ts', message: 'missing' },
    });
    await expect(runSessionAction(context, {
      action: 'open_in_tab',
      path: 'missing.ts',
      intent: 'preview',
    })).rejects.toThrow('missing');
    await expect(runSessionAction(context, {
      action: 'open_in_tab',
      path: 'directory',
      intent: 'preview',
    })).rejects.toThrow('path is not a file');

    fixture.sqlite.prepare("UPDATE sessions SET archived_at = datetime('now') WHERE id = 'caller'").run();
    await expect(runSessionAction(context, {
      action: 'open_in_tab',
      path: 'src/index.ts',
      intent: 'pinned',
    })).rejects.toThrow('current session is closed');
  });

  // Retargeted to PTY children: an ACP spawn no longer waits on any start (session-life owns it), so only the
  // terminal leg still has a start a sibling could queue behind.
  it('does not serialize siblings that share the current workspace', async () => {
    const firstStart = deferred<undefined>();
    mocks.ptyStartSession
      .mockImplementationOnce(() => firstStart.promise)
      .mockResolvedValueOnce(undefined);

    const firstSpawn = runSessionAction(context, {
      action: 'spawn',
      prompt: 'First sibling remains in start.',
      transport: 'pty',
    });
    await vi.waitFor(() => expect(mocks.ptyStartSession).toHaveBeenCalledTimes(1));

    const secondSpawn = runSessionAction(context, {
      action: 'spawn',
      prompt: 'Second sibling must not queue behind it.',
      transport: 'pty',
    });
    await expect(secondSpawn).resolves.toEqual(
      expect.objectContaining({ parent_session_id: 'caller' })
    );

    firstStart.resolve(undefined);
    await expect(firstSpawn).resolves.toEqual(
      expect.objectContaining({ parent_session_id: 'caller' })
    );
    expect(childRows()).toHaveLength(2);
  });

  it('admits ACP siblings without waiting on either start', async () => {
    const first = (await runSessionAction(context, { action: 'spawn', prompt: 'First ACP sibling.' })) as { session_id: string };
    const second = (await runSessionAction(context, { action: 'spawn', prompt: 'Second ACP sibling.' })) as { session_id: string };
    expect(admittedTurns(first.session_id)).toHaveLength(1);
    expect(admittedTurns(second.session_id)).toHaveLength(1);
    expect(mocks.startSession).not.toHaveBeenCalled();
    expect(childRows()).toHaveLength(2);
  });

  // owner 2026-10-30: folder and parent are orthogonal — naming another folder still nests by default; only parent_session_id:null
  // leaves the child at the root.
  it('nests under the caller by default even in another folder; parent_session_id:null leaves it a root session there', async () => {
    project2Root();
    const otherProject = (await runSessionAction(context, {
      action: 'spawn',
      prompt: 'Work in the other repo for me.',
      cwd: '/other',
    })) as { session_id: string; parent_session_id: string | null };
    expect(otherProject.parent_session_id).toBe('caller');
    expect(fixture.sqlite.prepare('SELECT project_id, parent_session_id, spawned_by_session_id FROM sessions WHERE id = ?').get(otherProject.session_id))
      .toEqual({ project_id: 'project-2', parent_session_id: 'caller', spawned_by_session_id: 'caller' });
    const flat = (await runSessionAction(context, {
      action: 'spawn',
      prompt: 'A session of your own in the other repo.',
      cwd: '/other',
      parent_session_id: null,
      chat_id: 'chat-7',
    })) as { session_id: string; parent_session_id: string | null };
    expect(flat.parent_session_id).toBeNull();
    expect(fixture.sqlite.prepare('SELECT project_id, parent_session_id, spawned_by_session_id FROM sessions WHERE id = ?').get(flat.session_id))
      .toEqual({ project_id: 'project-2', parent_session_id: null, spawned_by_session_id: 'caller' });
    expect(await runSessionAction(context, { action: 'children' })).toEqual([
      expect.objectContaining({ session_id: otherProject.session_id, parent_session_id: 'caller', chat_id: 'chat-7' }),
    ]);
  });

  function makePtyCaller() {
    fixture.sqlite.prepare('UPDATE sessions SET runtime = ? WHERE id = ?').run('pty', 'caller');
  }

  it('chooses a local parent independently of the spawner and folder before starting', async () => {
    project2Root();
    fixture.sqlite.prepare("INSERT INTO sessions (id, project_id, runtime, config) VALUES ('chosen-parent', 'project-1', 'acp', json_object('version', '1', 'type', 'acp', 'agentDisplayName', 'Parent', 'birthChatId', 'chat-7'))").run();
    const child = await runSessionAction(context, {
      action: 'spawn', prompt: 'Work elsewhere.', cwd: '/other', parent_session_id: 'chosen-parent',
    }) as { session_id: string; parent_session_id: string | null };
    expect(child.parent_session_id).toBe('chosen-parent');
    expect(fixture.sqlite.prepare('SELECT project_id, parent_session_id, spawned_by_session_id FROM sessions WHERE id = ?').get(child.session_id))
      .toEqual({ project_id: 'project-2', parent_session_id: 'chosen-parent', spawned_by_session_id: 'caller' });
    expect(await runSessionAction(context, { action: 'children', session_id: 'chosen-parent' }))
      .toEqual([expect.objectContaining({ session_id: child.session_id })]);
    expect(await runSessionAction(context, { action: 'children' })).toEqual([]);
  });

  it('rejects an unavailable parent before creating or starting a child', async () => {
    await expect(runSessionAction(context, { action: 'spawn', prompt: 'x', parent_session_id: 'not-owned-or-missing' }))
      .rejects.toThrow('parent session not found on any of your machines');
    expect(childRows()).toEqual([]);
    expectNothingStarted();
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  it.each([false, true])('stores a chosen parent on a third machine and preserves the spawner (remote caller: %s)', async (remoteCaller) => {
    project2Root();
    // The chosen parent moved from the old tree to the new one inside the remote list cache window.
    const list = vi.fn<OtherMachines['sessions']>(async (_since, options) => {
      const root = options?.fresh ? 'new-root' : 'old-root';
      const remote = (conversationId: string, parentConversationId: string | null, bornInChatId: string) => ({
        deviceId: 'device-c', label: 'Third computer',
        session: { conversationId, projectId: 'remote-project', parentConversationId, bornInChatId } as SessionpageSessionSummary,
      });
      return {
        sessions: [...REMOTE_CALLERS, remote('chosen-remote', root, 'chat-9'), remote('old-root', null, 'chat-9'), remote('new-root', null, 'chat-7')],
        unreached: [{ deviceId: 'device-d', label: 'Offline computer', detail: 'no answer' }],
      };
    });
    setOtherMachines({
      devices: async () => [], deviceRows: async () => [], isThisDevice: async () => false, newAgentPolicy: async () => 'allow', groupFolders: async () => ['/repo/ws-1', '/other'], runScript: vi.fn(), appSpawn: vi.fn(),
      sessions: list,
      archive: vi.fn(), appMessage: vi.fn(), appCall: vi.fn(), appPut: vi.fn(), appBundle: vi.fn(), appHistory: vi.fn(), sessionHome: vi.fn(),
    });
    const action = { action: 'spawn' as const, prompt: 'x', cwd: '/other', parent_session_id: 'chosen-remote' };
    const child = await (remoteCaller
      ? runRemoteSessionAction({ deviceId: 'device-a', deviceLabel: null, sessionId: 'remote-spawner', agentUserId: null, name: null, harness: 'codex', transport: 'acp', model: null, platformModel: null }, action)
      : runSessionAction(context, action)) as { session_id: string; parent_session_id: string; not_reached: string[]; spawned_by_session_id: string };
    expect(child).toMatchObject({ parent_session_id: 'chosen-remote', chat_id: 'chat-7', spawned_by_session_id: remoteCaller ? 'remote-spawner' : 'caller' });
    expect(list).toHaveBeenCalledExactlyOnceWith(null, { fresh: true });
    await expect(sessionBirthGroup(child.session_id)).resolves.toEqual({ chatId: 'chat-7', asTask: true });
    // Its whole tree was reached: the offline computer did not stand in the way.
    expect(child).not.toHaveProperty('not_reached');
    const row = fixture.sqlite.prepare('SELECT parent_session_id, spawned_by_session_id, config FROM sessions WHERE id = ?').get(child.session_id) as { parent_session_id: string | null; spawned_by_session_id: string | null; config: string };
    expect(row.parent_session_id).toBeNull();
    expect(row.spawned_by_session_id).toBe(remoteCaller ? null : 'caller');
    const config = JSON.parse(row.config);
    expect(config.parentRemote).toEqual({ deviceId: 'device-c', sessionId: 'chosen-remote' });
    if (remoteCaller) expect(config.spawnedByRemote).toMatchObject({ deviceId: 'device-a', sessionId: 'remote-spawner' });
    else expect(config).not.toHaveProperty('spawnedByRemote');
    expect(await runSessionAction(context, { action: 'children', session_id: 'chosen-remote' }))
      .toEqual([expect.objectContaining({ session_id: child.session_id })]);
    expect(await runSessionAction(context, { action: 'children' })).toEqual([]);
  });

  it('refuses a parent whose tree cannot be followed to its root, naming the machine not reached', async () => {
    setOtherMachines({
      devices: async () => [], deviceRows: async () => [], isThisDevice: async () => false, newAgentPolicy: async () => 'allow', groupFolders: async () => ['/repo/ws-1'], runScript: vi.fn(), appSpawn: vi.fn(),
      sessions: async () => ({
        sessions: [{ deviceId: 'device-c', label: 'Third computer', session: { conversationId: 'chosen-remote', projectId: 'remote-project', parentConversationId: 'unreachable-ancestor' } as SessionpageSessionSummary }],
        unreached: [{ deviceId: 'device-d', label: 'Offline computer', detail: 'no answer' }],
      }),
      archive: vi.fn(), appMessage: vi.fn(), appCall: vi.fn(), appPut: vi.fn(), appBundle: vi.fn(), appHistory: vi.fn(), sessionHome: vi.fn(),
    });
    await expect(runSessionAction(context, { action: 'spawn', prompt: 'x', parent_session_id: 'chosen-remote' }))
      .rejects.toThrow('session:unreachable-ancestor, above session:chosen-remote, was not found on any of your machines (not reached: Offline computer)');
    expect(childRows()).toEqual([]);
    expectNothingStarted();
  });

  // owner 12-11 (work msg:c7d0155c): every session_spawn child's tree has its root in a group (spawnTreeHome); App spawns keep NOT_IN_ANY_CHAT.
  describe('a session_spawn child lives in its tree\'s group', () => {
    function outsideEveryGroup(sessionId: string): void {
      fixture.sqlite.prepare(`UPDATE sessions SET config = json_remove(config, '$.birthChatId') WHERE id = ?`).run(sessionId);
    }

    it('refuses a child under an agent in no group, saying where to place it instead', async () => {
      outsideEveryGroup('caller');
      for (const action of [
        { action: 'spawn' as const, prompt: 'x' },
        { action: 'spawn' as const, prompt: 'x', chat_id: 'chat-7' },
      ]) {
        await expect(runSessionAction(context, action)).rejects.toThrow(
          'session:caller is not in any group, so a child cannot be placed under it. Pass parent_session_id of a session that lives in a group '
          + '(session_peers) to place it under that session, or parent_session_id: null with a group\'s chat_id to start it top-level in that group, listed under no session.',
        );
      }
      expect(childRows()).toEqual([]);
      expectNothingStarted();
      expect(mocks.groupFolders).not.toHaveBeenCalled();
    });

    it('lets an agent in no group place its child under a session in a group, born in that group', async () => {
      outsideEveryGroup('caller');
      insertSession('grouped', { birthChatId: 'chat-9' });
      const child = await runSessionAction(context, { action: 'spawn', prompt: 'x', parent_session_id: 'grouped' }) as { session_id: string; chat_id: string | null; parent_session_id: string | null; message_route: unknown };
      expect(child).toMatchObject({ chat_id: 'chat-9', parent_session_id: 'grouped' });
      expect(child.message_route).toEqual({ tool: 'message_send', chat_id: 'chat-9', to_user_ids: [`session:${child.session_id}`] });
      expect(mocks.groupFolders).toHaveBeenCalledWith('chat-9');
      await expect(sessionBirthGroup(child.session_id)).resolves.toEqual({ chatId: 'chat-9', asTask: true });
    });

    it('lets an agent in no group start a top-level agent in a group it names, and only with one', async () => {
      outsideEveryGroup('caller');
      await expect(runSessionAction(context, { action: 'spawn', prompt: 'x', parent_session_id: null }))
        .rejects.toThrow('chat_id is required for a top-level agent (parent_session_id: null, listed under no session): pass the group it starts in, from group_list. To list it under you instead, leave parent_session_id out; that works only when your session tree lives in a group.');
      expect(childRows()).toEqual([]);
      const top = await runSessionAction(context, { action: 'spawn', prompt: 'x', parent_session_id: null, chat_id: 'chat-9' }) as { session_id: string; chat_id: string | null; parent_session_id: string | null };
      expect(top).toMatchObject({ chat_id: 'chat-9', parent_session_id: null });
      await expect(sessionBirthGroup(top.session_id)).resolves.toEqual({ chatId: 'chat-9', asTask: true });
    });

    it('without chat_id joins the group its tree\'s root was created in, however deep the parent is', async () => {
      insertSession('root-9', { birthChatId: 'chat-9' });
      // A middle session created before 12-11 in no chat of its own: its tree still lives where its root does.
      insertSession('middle', { parent: 'root-9' });
      const child = await runSessionAction(context, { action: 'spawn', prompt: 'x', parent_session_id: 'middle' }) as { session_id: string; chat_id: string | null };
      expect(child.chat_id).toBe('chat-9');
      await expect(sessionBirthGroup(child.session_id)).resolves.toEqual({ chatId: 'chat-9', asTask: true });
      // Named, the same group is accepted.
      const named = await runSessionAction(context, { action: 'spawn', prompt: 'x', parent_session_id: 'middle', chat_id: 'chat-9' }) as { chat_id: string | null };
      expect(named.chat_id).toBe('chat-9');
    });

    it('refuses another group than the one its tree lives in', async () => {
      await expect(runSessionAction(context, { action: 'spawn', prompt: 'x', chat_id: 'chat-9' })).rejects.toThrow(
        'a child under session:caller lives in that session\'s group (chat_id chat-7). To keep it under session:caller, omit chat_id: it starts in chat_id chat-7. '
        + 'Only to start it in chat_id chat-9 instead, pass parent_session_id: null: it is then top-level, listed under no session (session_set_parent can reparent the listing later; its group stays).',
      );
      expect(childRows()).toEqual([]);
      expectNothingStarted();
    });

    // work msg:1ecb42d9: an agent passed null only to name a group, and its children went top-level unnoticed.
    it('says over MCP where a spawned agent is listed, and what null costs', async () => {
      const server = new McpServer({ name: 'spawn-placement', version: '1' });
      registerGuguSessionTools(server,
        (action, signal) => runSessionAction(context, action as Parameters<typeof runSessionAction>[1], signal),
        work => work);
      const client = new Client({ name: 'spawn-placement-reader', version: '1' });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      const spawn = async (args: Record<string, unknown>) => {
        const response = await client.callTool({ name: 'session_spawn', arguments: { prompt: 'x', ...args } });
        const text = (response.content as Array<{ text?: string }>).map(block => block.text).join('\n');
        return response.isError ? text : JSON.parse(text);
      };
      try {
        await expect(spawn({})).resolves.toMatchObject({ parent_session_id: 'session:caller', placement: 'listed under session:caller' });
        await expect(spawn({ parent_session_id: null, chat_id: 'chat-9' }))
          .resolves.toMatchObject({ parent_session_id: null, placement: 'top-level: listed under no session' });
        await expect(spawn({ chat_id: 'chat-9' })).resolves.toContain('pass parent_session_id: null: it is then top-level, listed under no session');
      } finally {
        await client.close();
        await server.close();
      }
    });

    it('decides a spawn from another machine by the same rule', async () => {
      project2Root();
      const caller: RemoteSessionCaller = { deviceId: 'device-a', deviceLabel: 'mac1', sessionId: 'remote-loose', agentUserId: null, name: null, harness: 'codex', transport: 'acp', model: null, platformModel: null };
      setOtherMachines({
        groupFolders: mocks.groupFolders, newAgentPolicy: mocks.newAgentPolicy,
        sessions: async () => ({ sessions: [{ deviceId: 'device-a', label: 'mac1', session: { conversationId: 'remote-loose', projectId: 'remote-project', parentConversationId: null, bornInChatId: null } as SessionpageSessionSummary }], unreached: [] }),
      } as unknown as OtherMachines);
      await expect(runRemoteSessionAction(caller, { action: 'spawn', prompt: 'x' })).rejects.toThrow('session:remote-loose is not in any group, so a child cannot be placed under it.');
      await expect(runRemoteSessionAction(caller, { action: 'spawn', prompt: 'x', parent_session_id: 'caller', chat_id: 'chat-9' }))
        .rejects.toThrow('a child under session:caller lives in that session\'s group (chat_id chat-7)');
      expect(childRows()).toEqual([]);
      const under = await runRemoteSessionAction(caller, { action: 'spawn', prompt: 'x', cwd: '/other', parent_session_id: 'caller' }) as { chat_id: string | null; parent_session_id: string | null };
      expect(under).toMatchObject({ chat_id: 'chat-7', parent_session_id: 'caller' });
    });

    it('keeps a child made in no group before 12-11 working: get, children and messages reach it as before', async () => {
      insertSession('old-loose', { parent: 'caller' });
      await expect(runSessionAction(context, { action: 'get', session_id: 'old-loose' })).resolves.toMatchObject({ session_id: 'old-loose', chat_id: null, parent_session_id: 'caller' });
      expect(await runSessionAction(context, { action: 'children' })).toEqual([expect.objectContaining({ session_id: 'old-loose', chat_id: null })]);
      mocks.sendMessage.mockResolvedValue({ id: 'm1', status: 'delivered' });
      const sent = await runSessionAction(context, { action: 'message', session_ids: ['old-loose'], text: 'still there?' }) as { recipients: Array<{ to: string; status: string }> };
      expect(sent.recipients).toEqual([expect.objectContaining({ to: 'session:old-loose', status: 'delivered' })]);
    });
  });

  function transportOfRow(sessionId: string): string | null {
    const row = fixture.sqlite
      .prepare('SELECT runtime FROM sessions WHERE id = ?')
      .get(sessionId) as { runtime: string | null } | undefined;
    return row?.runtime ?? null;
  }

  it('spawns the requested shape from either side when transport is explicit', async () => {
    makePtyCaller();
    const panelChild = (await runSessionAction(context, {
      action: 'spawn',
      prompt: 'Panel please.',
      transport: 'acp',
    })) as { session_id: string; transport: string };

    expect(panelChild.transport).toBe('acp');
    expect(transportOfRow(panelChild.session_id)).toBe('acp');
    expect(admittedTurns(panelChild.session_id)).toHaveLength(1);
    expect(mocks.ptyStartSession).not.toHaveBeenCalled();

    fixture.sqlite.prepare('UPDATE sessions SET runtime = ? WHERE id = ?').run('acp', 'caller');
    const terminalChild = (await runSessionAction(context, {
      action: 'spawn',
      prompt: 'Terminal please.',
      transport: 'pty',
    })) as { session_id: string; transport: string };

    expect(terminalChild.transport).toBe('pty');
    expect(transportOfRow(terminalChild.session_id)).toBe('pty');
    await vi.waitFor(() => expect(mocks.ptyStartSession).toHaveBeenCalledTimes(1));
    expect(admittedTurns(terminalChild.session_id)).toEqual([]);
  });

  it('refuses a terminal child, named or inherited, while terminal mode is off, and leaves no session behind', async () => {
    await appSettingsService.update('terminal', { ...await appSettingsService.get('terminal'), enabled: false });
    const rows = () => fixture.sqlite.prepare('SELECT id FROM sessions').all().length;
    const spawn = (extra: object) => runSessionAction(context, { action: 'spawn', prompt: 'go', ...extra }) as Promise<{ session_id: string; transport: string }>;

    await expect(spawn({ transport: 'pty' })).rejects.toThrow('transport: "acp"');
    makePtyCaller();
    await expect(spawn({})).rejects.toThrow('transport: "acp"');
    expect(rows()).toBe(1);
    expect(mocks.ptyStartSession).not.toHaveBeenCalled();

    await expect(spawn({ transport: 'acp' })).resolves.toMatchObject({ transport: 'acp' });
    expect(rows()).toBe(2);
  });

  it('reads the calling session and its preview when local get omits the target', async () => {
    await expect(runSessionAction(context, { action: 'get' })).resolves.toMatchObject({ session_id: 'caller' });
    expect(mocks.readSessionPreview).toHaveBeenCalledWith('caller', undefined, { once: true });
  });

  it('returns the same cache-only execution from both tools, and none for another target or legacy profile', async () => {
    fixture.sqlite.prepare("UPDATE sessions SET provider = 'claude', runtime = 'acp' WHERE id = 'caller'").run();
    const now = Date.now();
    const status = { providerId: 'claude', lifecycle: 'working', modelSource: 'harness', modelId: 'same-name',
      rateLimitReadAt: now, rateLimit: { status: 'allowed', window: 'five_hour', resetsAt: now + 60_000, utilization: .4 } };
    mocks.executionSummaries.caller = mocks.summaries.caller = status;
    const ctx = { agentId: 'agent-1', supabaseUrl: 'https://db.example.test', anonKey: '',
      getAccessToken: async () => { throw new Error('unexpected authentication'); } };
    const calls = { restGet: async () => [], restRpc: async () => [], trackRequest: <T>(work: Promise<T>) => work };
    const server: McpServer = createGuguImServer(() => ({
      ...ctx, readExecution: () => readOwnSessionExecution('caller'),
    }), calls);
    registerGuguSessionTools(server, (action, signal) => runSessionAction(context, action as Parameters<typeof runSessionAction>[1], signal), work => work);
    const client = new Client({ name: 'execution-reader', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const read = async (name: string, args: Record<string, unknown> = {}) => {
      const response = await client.callTool({ name, arguments: args });
      expect(response.isError, JSON.stringify(response.content)).not.toBe(true);
      return JSON.parse((response.content as Array<{ text?: string }>).map(block => block.text).join('\n'));
    };
    try {
      const legacy = JSON.parse(await callSocialTool(ctx, 'profile_whoami', {}, calls));
      const me = await read('profile_whoami', { session_id: 'other' });
      const expected = { harness: 'claude', model_id: 'same-name', billing_source: 'unknown',
        quota: { kind: 'subscription', read_at: now, windows: [{ window: 'five_hour', used_percent: 40, resets_at: now + 60_000 }] } };
      const snapshot = await read('session_get');
      expect(snapshot).toMatchObject({ execution: expected });
      expect(snapshot).not.toHaveProperty('runtime.rateLimitReadAt');
      await expect(runSessionAction({ ...context, executionSelf: false }, { action: 'get' })).resolves.not.toHaveProperty('execution');
      expect(await read('session_get', { session_id: 'session:caller' })).toEqual(snapshot);
      expect(me).toEqual({ ...legacy, execution: expected });
      expect(legacy).not.toHaveProperty('execution');
      insertPtyChild('other');
      mocks.executionSummaries.other = status;
      expect(await read('session_get', { session_id: 'session:other' })).not.toHaveProperty('execution');
    } finally {
      await client.close();
      await server.close();
      delete mocks.executionSummaries.caller;
      delete mocks.executionSummaries.other;
      delete mocks.summaries.caller;
    }
  });

  it('reports a target removed while its terminal stop was in flight', async () => {
    insertPtyChild('removed');
    mocks.lifeInterrupt.mockImplementationOnce(async () => {
      fixture.sqlite.prepare("DELETE FROM sessions WHERE id = 'removed'").run();
    });
    await expect(runSessionAction(context, {
      action: 'stop', session_id: 'removed',
    })).rejects.toThrow('session disappeared after stop');
    expect(mocks.lifeInterrupt).toHaveBeenCalledOnce();
  });

  it('reads a pty child status from its agent-hook row and stops it through session-life', async () => {
    insertPtyChild('pty-child', 'working', 'caller');
    // An ACP summary carrying the same id must not be able to speak for a pty session — that is the
    // whole point of routing status by transport rather than by whatever signal happens to be present.
    mocks.summaries = {
      'pty-child': {
        lifecycle: 'ready',
        isGenerating: false,
        queuedPromptCount: 0,
        pendingPermissionCount: 0,
        backgroundAgentCount: 0,
      },
    };

    await expect(
      runSessionAction(context, { action: 'get', session_id: 'pty-child' })
    ).resolves.toEqual(
      expect.objectContaining({ transport: 'pty', status: 'working', runtime: null })
    );

    fixture.sqlite
      .prepare('UPDATE sessions SET agent_status = ? WHERE id = ?')
      .run('needs_user', 'pty-child');
    await expect(
      runSessionAction(context, { action: 'get', session_id: 'pty-child' })
    ).resolves.toEqual(expect.objectContaining({ status: 'needs_user' }));

    await runSessionAction(context, { action: 'stop', session_id: 'pty-child' });
    expect(mocks.lifeInterrupt).toHaveBeenCalledWith('pty-child', { k: 'interrupt', reason: 'user-stop' });
  });

  // #6095 —— stop 之后进程已经没了,而 `session_stop` / `session_children` / `session_get` 三个读数
  // 连续 4 分钟都还是 `working`:pty 的回合状态全靠 harness 打回的 hook 边沿,而**被杀掉的进程打不出
  // 任何边沿**,那一列就永远停在最后一次 start 上。编排方因此只能退回去查操作系统进程表。
  // #6546 —— 停掉的会话照样收得进 session_message,所以读数是「被打断、空闲」(ready),不是 closed。
  it('reports a stopped pty child from the interrupt its stop wrote, on every reader', async () => {
    insertPtyChild('pty-child', 'working', 'caller');
    // 起点就是票里那一格:最后一条边沿是 start ⇒ 这一行停在 working。
    await expect(
      runSessionAction(context, { action: 'get', session_id: 'pty-child' })
    ).resolves.toEqual(expect.objectContaining({ transport: 'pty', status: 'working' }));

    // transport 那一步把「被打断」交给写入者 —— 顺序就是判据:stop 的回执必须是这一步**之后**读的行,
    // 读了旧快照就还是 working。
    mocks.lifeInterrupt.mockImplementation(async (id: string) => {
      markInterrupted(id);
    });

    await expect(
      runSessionAction(context, { action: 'stop', session_id: 'pty-child' })
    ).resolves.toEqual(
      expect.objectContaining({ session_id: 'pty-child', transport: 'pty', status: 'idle', detail: 'plain' })
    );
    await expect(
      runSessionAction(context, { action: 'get', session_id: 'pty-child' })
    ).resolves.toEqual(expect.objectContaining({ status: 'idle' }));
    await expect(runSessionAction(context, { action: 'children' })).resolves.toEqual([
      expect.objectContaining({ session_id: 'pty-child', status: 'idle' }),
    ]);
  });

  // 阳控:同一个读法,只是没有 stop —— 必须仍然照 agent_status 报。
  it('keeps reporting a live pty child from its agent-hook row when no stop was recorded', async () => {
    insertPtyChild('pty-child', 'working', 'caller');
    fixture.sqlite
      .prepare('UPDATE sessions SET config = ? WHERE id = ?')
      .run(JSON.stringify({ version: '1', type: 'pty', agentDisplayName: 'Terminal child' }), 'pty-child');

    await expect(
      runSessionAction(context, { action: 'get', session_id: 'pty-child' })
    ).resolves.toEqual(expect.objectContaining({ status: 'working' }));
  });

  it('presents the persisted session creation instant in the owner’s zone without changing SQLite', async () => {
    const id = 'owner-zone-creation';
    insertPtyChild(id, 'idle', 'caller');
    const stored = '2026-03-08 07:00:00';
    fixture.sqlite.prepare('UPDATE sessions SET created_at = ? WHERE id = ?').run(stored, id);
    const server = new McpServer({ name: 'session-timestamp-regression', version: '1' });
    registerGuguSessionTools(server,
      (action, signal) => runSessionAction(context, action as Parameters<typeof runSessionAction>[1], signal),
      work => work);
    const client = new Client({ name: 'session-timestamp-reader', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    setOwnerTimeZoneContext({ time_zone: 'America/New_York', status: 'device', source_device_id: 'test-device',
      source_last_seen_at: null, read_at: '2026-03-08T07:00:00Z' });
    try {
      const result = await client.callTool({ name: 'session_get', arguments: { session_id: `session:${id}` } });
      expect(result.isError).not.toBe(true);
      expect(result.content).toEqual([expect.objectContaining({ type: 'text', text: expect.stringContaining('"created_at":"2026-03-08T03:00:00-04:00"') })]);
      expect(fixture.sqlite.prepare('SELECT created_at FROM sessions WHERE id = ?').pluck().get(id)).toBe(stored);
      const { emdashSessionpageSessionFacts: facts } = await import('./session-bridge-facts');
      expect((await facts()).find(row => row.sessionId === id)?.createdAt).toBe(stored);
    } finally {
      setOwnerTimeZoneContext(null);
      await client.close();
      await server.close();
    }
  });

  it('#2038 get and paged children report the actual Codex model before and after a live switch', async () => {
    const id = 'codex-reported-2038';
    insertPtyChild(id, 'idle', 'caller');
    fixture.sqlite.prepare('UPDATE sessions SET provider = ?, runtime = ? WHERE id = ?').run('codex', 'acp', id);
    await recordSessionPlatformModel(id, null);
    const server = new McpServer({ name: 'session-model-regression', version: '1' });
    registerGuguSessionTools(server,
      (action, signal) => runSessionAction(context, action as Parameters<typeof runSessionAction>[1], signal),
      work => work);
    const client = new Client({ name: 'session-model-reader', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const call = async (name: string, args: Record<string, unknown>) => {
      const response = await client.callTool({ name, arguments: args });
      expect(response.isError, JSON.stringify(response.content)).not.toBe(true);
      const content = response.content as Array<{ type: string; text?: string }>;
      return JSON.parse(content.filter(block => block.type === 'text').map(block => block.text).join('\n'));
    };
    try {
      const before = await call('session_get', { session_id: `session:${id}` });
      expect(before.model).toEqual({ source: 'harness', id: null });
      await recordReportedSessionModel(id, 'gpt-6.2-sol', 'harness');
      const after = await call('session_get', { session_id: `session:${id}` });
      expect(after.model).toEqual({ source: 'harness', id: 'gpt-6.2-sol', spawn_model_id: 'gpt-6.2-sol' });
      const { emdashSessionpageSessionFacts } = await import('./session-bridge-facts');
      expect((await emdashSessionpageSessionFacts()).find(row => row.sessionId === id)?.model).toEqual(after.model);
      await recordReportedSessionModel(id, 'gpt-6.2-astra', 'harness');
      const switched = await call('session_get', { session_id: `session:${id}` });
      expect(switched.model).toEqual({ source: 'harness', id: 'gpt-6.2-astra', spawn_model_id: 'gpt-6.2-astra' });
      const children = await call('session_children', {});
      expect(children.items.find((row: { session_id: string }) => row.session_id === `session:${id}`)?.model)
        .toEqual(switched.model);
    } finally {
      await client.close();
      await server.close();
      await forgetReportedSessionModel(id);
    }
  });

  it('session_search answers with the task search people use, typed session ids, and no local project id', async () => {
    mocks.searchSessionTurns.mockResolvedValueOnce([{ sessionId: 'searched', projectId: 'local-project', title: 'Release notes', archived: false,
      itemId: 'searched:creation:0', role: 'user', excerpt: 'notes about faster search', at: '2026-12-06 00:12:00', activity: null }]);
    const server = new McpServer({ name: 'session-search', version: '1' });
    registerGuguSessionTools(server, (action, signal) => runSessionAction(context, action as Parameters<typeof runSessionAction>[1], signal), work => work);
    const client = new Client({ name: 'session-search-reader', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const response = await client.callTool({ name: 'session_search', arguments: { query: 'faster', limit: 5 } });
      expect(response.isError, JSON.stringify(response.content)).not.toBe(true);
      const text = (response.content as Array<{ type: string; text?: string }>).filter(block => block.type === 'text').map(block => block.text).join('\n');
      expect(JSON.parse(text)).toEqual({ hits: [{ session_id: 'session:searched', title: 'Release notes', archived: false, role: 'user',
        excerpt: 'notes about faster search', at: '2026-12-06 00:12:00' }] });
      expect(mocks.searchSessionTurns).toHaveBeenCalledWith('faster', 5);
      // Asked about the caller's own running turn, with the live reads (never anything the agent passed).
      expect(mocks.ownerAsked).toHaveBeenCalledWith('caller', { live: true });
      expect(text).not.toContain('local-project');
      expect((await client.callTool({ name: 'session_search', arguments: { query: '  ' } })).isError).toBe(true);
      // Refused: the search never runs and the agent reads why.
      mocks.searchSessionTurns.mockClear();
      mocks.ownerAsked.mockRejectedValueOnce(new Error('session_search: message msg:m2 of this turn was sent by someone other than your owner. It answers only when every message of this turn is your owner\'s own.'));
      const refused = await client.callTool({ name: 'session_search', arguments: { query: 'faster' } });
      expect(refused.isError).toBe(true);
      expect(JSON.stringify(refused.content)).toContain('sent by someone other than your owner');
      expect(mocks.searchSessionTurns).not.toHaveBeenCalled();
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('#2007 pages child metadata before reading model decisions/runtime/previews and batch-enriches only selected ids', async () => {
    for (const id of ['selected', 'unselected', 'legacy-child']) insertPtyChild(id, 'idle', 'caller');
    await recordSessionPlatformModel('selected', { modelId: 'chosen-model' });
    fixture.sqlite.prepare("UPDATE sessions SET parent_session_id = NULL, config = json_set(config, '$.parentRemote', json_object('deviceId', 'remote-device', 'sessionId', 'caller')) WHERE id = 'legacy-child'").run();
    const models = await import('./platform-model-selection');
    const single = vi.spyOn(models, 'sessionPlatformModel');
    const batch = vi.spyOn(models, 'sessionPlatformModels');
    mocks.readSessionPreview.mockClear();
    try {
      const index = await runSessionAction(context, { action: 'children', metadata_only: true }) as Array<Record<string, unknown>>;
      expect(index.map(row => row.session_id).sort()).toEqual(['legacy-child', 'selected', 'unselected']);
      expect(index.every(row => !('model' in row) && !('runtime' in row) && !('preview' in row))).toBe(true);
      expect(single).not.toHaveBeenCalled();
      expect(batch).not.toHaveBeenCalled();
      expect(mocks.readSessionPreview).not.toHaveBeenCalled();
      const details = await runSessionAction(context, { action: 'get_many', session_ids: ['selected', 'missing'] });
      expect(details).toEqual([
        expect.objectContaining({ session_id: 'selected', model: { source: 'gugu', id: 'chosen-model', spawn_model_id: 'platform:chosen-model' } }),
        expect.objectContaining({ session_id: 'missing', preview: { error: { code: 'session_not_found', message: expect.any(String) } } }),
      ]);
      expect(batch).toHaveBeenCalledExactlyOnceWith(['selected', 'missing']);
      expect(single).not.toHaveBeenCalled();
      expect(mocks.readSessionPreview).toHaveBeenCalledExactlyOnceWith('selected', undefined, { once: true });
      await expect(runSessionAction(context, { action: 'get_many', session_ids: Array.from({ length: 33 }, (_, i) => `id-${i}`) })).rejects.toThrow('at most 32');
    } finally { single.mockRestore(); batch.mockRestore(); }
  });

  it('#2007 get_many reads previews on a bounded pool: at most SESSION_PREVIEW_CONCURRENCY in flight, request order kept, a failing row stays on its row', async () => {
    const ids = Array.from({ length: 20 }, (_, i) => `pool-${i}`);
    for (const id of ids) insertPtyChild(id, 'idle', 'caller');
    const gates = new Map<string, () => void>();
    let inFlight = 0;
    let peak = 0;
    const original = mocks.readSessionPreview.getMockImplementation();
    mocks.readSessionPreview.mockClear();
    mocks.readSessionPreview.mockImplementation(async (sessionId: string) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise<void>((resolve) => gates.set(sessionId, resolve));
      inFlight -= 1;
      if (sessionId === 'pool-3') throw new Error('boom');
      if (sessionId === 'pool-4') return { ok: false, error: { code: 'record_not_found', message: 'gone' } };
      return { ok: true, value: { running: false, now: null, ended: { kind: 'done', reason: 'end_turn' }, entries: [{ kind: 'text', id: `${sessionId}-a`, text: sessionId, truncated: false, at: null }] } };
    });
    try {
      const pending = runSessionAction(context, { action: 'get_many', session_ids: ids }) as Promise<Array<{ session_id: string; preview: { entries: Array<{ text: string }> } }>>;
      let done = false;
      void pending.then(() => { done = true; }, () => { done = true; });
      // The pool fills up to the cap at once (reads really overlap) and nothing beyond the cap starts while they are held.
      await vi.waitFor(() => expect(gates.size).toBe(SESSION_PREVIEW_CONCURRENCY));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(mocks.readSessionPreview).toHaveBeenCalledTimes(SESSION_PREVIEW_CONCURRENCY);
      // Finish them newest-first so completion order is the reverse of request order; the pool keeps refilling.
      while (!done) {
        for (const [id, release] of [...gates].reverse()) { gates.delete(id); release(); }
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      const rows = await pending;
      expect(peak).toBe(SESSION_PREVIEW_CONCURRENCY);
      expect(mocks.readSessionPreview).toHaveBeenCalledTimes(ids.length);
      expect(rows.map((row) => row.session_id)).toEqual(ids);
      expect(rows[3].preview).toEqual({ error: { code: 'preview_failed', message: 'boom' } });
      expect(rows[4].preview).toEqual({ error: { code: 'record_not_found', message: 'gone' } });
      expect(rows.filter((_, i) => i !== 3 && i !== 4).every((row) => row.preview.entries[0].text === row.session_id)).toBe(true);
    } finally { mocks.readSessionPreview.mockImplementation(original!); }
  });

  // 被拒停住的 child 在状态上与做完的一模一样(idle):session_get 上的 preview.ended 把两者分开。
  // 宿主的 children 不算近况(#7379 复核):工具层切完窗以后才对窗内的行逐个走 get。
  it('session_get carries how the last turn ended; children reads no preview; an unreadable record is said on its row', async () => {
    insertPtyChild('refused', 'idle', 'caller');
    insertPtyChild('unreadable', 'idle', 'caller');
    const original = mocks.readSessionPreview.getMockImplementation();
    mocks.readSessionPreview.mockClear();
    mocks.readSessionPreview.mockImplementation(async (sessionId: string) =>
      sessionId === 'unreadable'
        ? { ok: false, error: { code: 'record_not_found', message: '找不到 claude 会话记录' } }
        : {
            ok: true,
            value: {
              running: false,
              now: null,
              ended: { kind: 'done', reason: 'refusal' },
              entries: [{ kind: 'text', id: `${sessionId}-a1`, text: '写到一半', truncated: false, at: null }],
            },
          });
    try {
      const children = (await runSessionAction(context, { action: 'children' })) as Array<Record<string, unknown>>;
      expect(children.map((child) => child.session_id).sort()).toEqual(['refused', 'unreadable']);
      expect(children.every((child) => !('preview' in child))).toBe(true);
      expect(mocks.readSessionPreview).not.toHaveBeenCalled();

      await expect(runSessionAction(context, { action: 'get', session_id: 'refused' })).resolves.toEqual(
        expect.objectContaining({
          status: 'idle',
          preview: {
            running: false,
            now: null,
            ended: { kind: 'done', reason: 'refusal' },
            // 给界面对位用的 id 不出给 agent。
            entries: [{ kind: 'text', text: '写到一半', truncated: false, at: null }],
          },
        }),
      );
      await expect(runSessionAction(context, { action: 'get', session_id: 'unreadable' })).resolves.toEqual(
        expect.objectContaining({ preview: { error: { code: 'record_not_found', message: '找不到 claude 会话记录' } } }),
      );
      expect(mocks.readSessionPreview).toHaveBeenCalledTimes(2);
    } finally {
      mocks.readSessionPreview.mockImplementation(original!);
    }
  });

  // 同一条规则的 ACP 面:它有一份真的 live summary,所以 stop 的回执要读**那一份**。
  // 此前这里传的是 `{}` —— 一个「我没读」冒充的读数,于是回执恒为 unknown,而一毫秒后的
  // `session_get` 对同一条会话给出另一个答案。
  it('answers stop on an acp child from the live summary, not from an empty one', async () => {
    const child = (await runSessionAction(context, {
      action: 'spawn',
      prompt: 'Panel child.',
      transport: 'acp',
    })) as { session_id: string };
    expect(admittedTurns(child.session_id)).toHaveLength(1);

    mocks.summaries = {
      [child.session_id]: {
        lifecycle: 'closed',
        isGenerating: false,
        queuedPromptCount: 0,
        pendingPermissionCount: 0,
        backgroundAgentCount: 0,
      },
    };

    // 写入者落下的「被打断」(真实产品里 settleSessionExited 写 idle/plain)。
    mocks.settleSessionExited.mockImplementationOnce(async ({ sessionId }) => markInterrupted(sessionId));
    const receipt = await runSessionAction(context, { action: 'stop', session_id: child.session_id });
    expect(mocks.settleSessionExited).toHaveBeenCalledWith(expect.objectContaining({ sessionId: child.session_id }));
    // 回执读的是停这一端落定之后的行,❌ 等状态桥下一次推送(那之前会读到旧的 working)。
    expect(receipt).toEqual(expect.objectContaining({
      transport: 'acp',
      status: 'idle',
      detail: 'plain',
      runtime: expect.objectContaining({ lifecycle: 'closed' }),
    }));
    // 回执与随后的 get 对同一条会话给同一个答案;「运行时没了」不是一种状态(#6546)。
    const after = await runSessionAction(context, { action: 'get', session_id: child.session_id });
    expect((receipt as { status: string }).status).toBe((after as { status: string }).status);
    expect((receipt as { status: string }).status).not.toBe('closed');
  });

  // Retargeted: an ACP startup failure is the session's own failed state in session-life, so spawn hands the start
  // over and returns; nothing here waits on it or archives the child for it.
  it('returns the child immediately and never archives it for its ACP start', async () => {
    const result = (await runSessionAction(context, {
      action: 'spawn',
      prompt: 'Will fail to start.',
    })) as { session_id: string; status: string };
    expect(admittedTurns(result.session_id)).toHaveLength(1);
    expect(mocks.startSession).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(fixture.sqlite.prepare('SELECT archived_at FROM sessions WHERE id = ?').get(result.session_id)).toEqual({ archived_at: null });
    expect(mocks.lifeInterrupt).not.toHaveBeenCalled();
  });

  it('takes the child back whole when cancellation lands after creation but before its start', async () => {
    const controller = new AbortController();
    mocks.emit.mockImplementationOnce(() => controller.abort(new Error('grant revoked')));
    const spawning = runSessionAction(context, { action: 'spawn', prompt: 'Orphan.' }, controller.signal);
    await expect(spawning).rejects.toThrow('grant revoked');
    expect(childRows()).toEqual([]);
    expectNothingStarted();
  });

  it('does not cancel provider startup after the spawn response is returned', async () => {
    const controller = new AbortController();
    const spawning = await runSessionAction(context, { action: 'spawn', prompt: 'Compensate.' }, controller.signal);
    controller.abort(new Error('request ended after spawn'));
    // The start was handed to session-life before the response; the abort neither interrupts nor archives it.
    expect(admittedTurns((spawning as { session_id: string }).session_id)).toHaveLength(1);
    await Promise.resolve();
    expect(mocks.lifeInterrupt).not.toHaveBeenCalled();
    expect(childRows()).toHaveLength(1);
    expect(fixture.sqlite.prepare('SELECT archived_at FROM sessions WHERE id = ?').get((spawning as { session_id: string }).session_id)).toEqual({ archived_at: null });
  });

  it('reaches a child in another folder and a session it did not spawn alike, but never stops itself', async () => {
    project2Root();
    const child = (await runSessionAction(context, {
      action: 'spawn',
      prompt: 'Work in the other repo.',
      cwd: '/other',
    })) as { session_id: string };
    fixture.sqlite
      .prepare(
        `INSERT INTO sessions (id, project_id, workspace_id, provider, runtime, config)
         VALUES ('unrelated', 'project-1', 'workspace-1', 'codex', 'acp', json_object('version', '1', 'type', 'acp', 'agentDisplayName', 'Unrelated'))`
      )
      .run();

    await expect(
      runSessionAction(context, { action: 'get', session_id: child.session_id })
    ).resolves.toEqual(
      expect.objectContaining({ session_id: child.session_id, chat_id: 'chat-7' })
    );
    await expect(
      runSessionAction(context, { action: 'stop', session_id: child.session_id })
    ).resolves.toEqual(expect.objectContaining({ session_id: child.session_id }));
    expect(mocks.lifeInterrupt).toHaveBeenCalledWith(child.session_id, { k: 'interrupt', reason: 'user-stop' });

    await expect(
      runSessionAction(context, { action: 'get', session_id: 'unrelated' })
    ).resolves.toEqual(expect.objectContaining({ session_id: 'unrelated', spawned_by_session_id: null }));
    await expect(
      runSessionAction(context, { action: 'stop', session_id: 'unrelated' })
    ).resolves.toEqual(expect.objectContaining({ session_id: 'unrelated' }));
    expect(mocks.lifeInterrupt).toHaveBeenCalledWith('unrelated', { k: 'interrupt', reason: 'user-stop' });
    expect(mocks.stopSession).not.toHaveBeenCalled();

    mocks.lifeInterrupt.mockClear();
    await expect(
      runSessionAction(context, { action: 'stop', session_id: context.sessionId })
    ).rejects.toThrow('a session cannot stop itself');
    expect(mocks.lifeInterrupt).not.toHaveBeenCalled();
  });

  const liveSummary = (sessionId: string, overrides: Record<string, unknown> = {}) => ({
    sessionId: sessionId,
    projectId: 'project-1',
    providerId: 'codex',
    lifecycle: 'working',
    isGenerating: true,
    lastStopReason: null,
    pendingPermissionCount: 0,
    backgroundAgentCount: 0,
    queuedPromptCount: 0,
    title: 'Child',
    updatedAt: 1,
    ...overrides,
  });
  const writeStatus = (sessionId: string, status: string, detail: string | null = null) =>
    fixture.sqlite
      .prepare('UPDATE sessions SET agent_status = ?, agent_status_detail = ? WHERE id = ?')
      .run(status, detail, sessionId);

  it('reports the same written status and live summary through children and get', async () => {
    const child = (await runSessionAction(context, {
      action: 'spawn',
      prompt: 'Ask for permission.',
    })) as { session_id: string };
    const summary = liveSummary(child.session_id, { pendingPermissionCount: 1 });
    mocks.summaries[child.session_id] = summary;
    writeStatus(child.session_id, 'needs_user', 'approval');

    const [fromChildren] = (await runSessionAction(context, {
      action: 'children',
    })) as Array<{ status: string; runtime: unknown }>;
    const fromGet = (await runSessionAction(context, {
      action: 'get',
      session_id: child.session_id,
    })) as { status: string; runtime: unknown };

    for (const reading of [fromChildren, fromGet]) {
      expect(reading).toEqual(expect.objectContaining({ status: 'needs_user', detail: 'approval', runtime: summary }));
    }
  });

  it('an ACP child without a live summary reports what the status writer wrote', async () => {
    const child = (await runSessionAction(context, {
      action: 'spawn',
      prompt: 'Disappear from the runtime.',
    })) as { session_id: string };
    writeStatus(child.session_id, 'working', 'running');

    await expect(
      runSessionAction(context, { action: 'get', session_id: child.session_id }),
    ).resolves.toEqual(expect.objectContaining({ status: 'working', runtime: null }));
  });

// spec session-graph「父会话是调用方的主动选择」+ session_set_parent(owner 2026-10-02): the parent edge can be changed at any
// time, by the same encoding spawn writes it with; who spawned a session stays as it was.
describe('session_set_parent', () => {
  const context: SessionCallerContext = {
    sessionId: 'caller',
    projectId: 'project-1',
    workspaceId: 'workspace-1',
  };

  function seed(id: string, parent: string | null, spawnedBy: string | null = null, config: Record<string, unknown> | null = null) {
    fixture.sqlite
      .prepare(
        `INSERT INTO sessions (id, project_id, workspace_id, provider, runtime, parent_session_id, spawned_by_session_id, config)
         VALUES (?, 'project-1', 'workspace-1', 'codex', 'acp', ?, ?, ?)`
      )
      .run(id, parent, spawnedBy, JSON.stringify({ version: '1', type: 'acp', agentDisplayName: `Session ${id}`, ...(config ?? {}) }));
  }

  function edges(id: string) {
    const row = fixture.sqlite
      .prepare('SELECT parent_session_id, spawned_by_session_id, config FROM sessions WHERE id = ?')
      .get(id) as { parent_session_id: string | null; spawned_by_session_id: string | null; config: string | null };
    return { parent: row.parent_session_id, spawnedBy: row.spawned_by_session_id, config: row.config ? JSON.parse(row.config) : null };
  }

  afterEach(() => setOtherMachines(null));

  const childIds = async (id: string) =>
    ((await runSessionAction(context, { action: 'children', session_id: id })) as Array<{ session_id: string }>)
      .map((row) => row.session_id);

  // owner 2026-10-08:session_children 与侧栏同一个关系 —— 挂在谁下面;派出去没挂的不是子会话,谁派的只是来历。
  it('lists children by the parent edge: a moved session follows its new parent, an unnested one is nobody\'s child', async () => {
    seed('someone-else', null);
    seed('moved', 'someone-else', 'someone-else');
    seed('standalone', null, 'caller');
    expect(await childIds('someone-else')).toEqual(['moved']);
    expect(await childIds('caller')).toEqual([]);

    await runSessionAction(context, { action: 'set_parent', session_id: 'moved', parent_session_id: 'caller' });

    expect(await childIds('caller')).toEqual(['moved']);
    expect(await childIds('someone-else')).toEqual([]);
    await expect(runSessionAction(context, { action: 'get', session_id: 'moved' }))
      .resolves.toEqual(expect.objectContaining({ parent_session_id: 'caller', spawned_by_session_id: 'someone-else' }));
  });

  it('lists a child that hangs under a session on another machine (config parentRemote) as that session\'s child', async () => {
    seed('visitor', null, null, { version: '1', type: 'acp', parentRemote: { deviceId: 'dev-far', sessionId: 'far-parent' } });
    seed('passer-by', null, null, { version: '1', type: 'acp', spawnedByRemote: { deviceId: 'dev-far', sessionId: 'far-parent' } });
    expect(await childIds('far-parent')).toEqual(['visitor']);
  });

  it('puts a session under another one and back out as a root; who spawned it stays, the list hears the change', async () => {
    seed('someone-else', null);
    seed('loose', null, 'someone-else');
    mocks.emit.mockClear();

    await expect(runSessionAction(context, { action: 'set_parent', session_id: 'loose', parent_session_id: 'caller' }))
      .resolves.toEqual({ session_id: 'loose', parent_session_id: 'caller' });
    expect(edges('loose')).toEqual(expect.objectContaining({ parent: 'caller', spawnedBy: 'someone-else' }));
    expect(mocks.emit).toHaveBeenCalledWith(sessionChangedChannel, expect.objectContaining({
      sessionId: 'loose', changes: { parentSessionId: 'caller' },
    }));
    await expect(runSessionAction(context, { action: 'get', session_id: 'loose' }))
      .resolves.toEqual(expect.objectContaining({ parent_session_id: 'caller' }));

    await runSessionAction(context, { action: 'set_parent', session_id: 'loose', parent_session_id: null });
    expect(edges('loose')).toEqual(expect.objectContaining({ parent: null, spawnedBy: 'someone-else' }));
  });

  it('lets a session move itself, unlike stop and archive', async () => {
    seed('other', null);
    await runSessionAction(context, { action: 'set_parent', session_id: 'caller', parent_session_id: 'other' });
    expect(edges('caller').parent).toBe('other');
  });

  it('refuses a cycle and a parent that is nowhere, before writing anything', async () => {
    seed('a', 'caller');
    seed('b', 'a');
    await expect(runSessionAction(context, { action: 'set_parent', session_id: 'caller', parent_session_id: 'b' }))
      .rejects.toThrow('that makes a cycle: session:b is under session:caller');
    await expect(runSessionAction(context, { action: 'set_parent', session_id: 'a', parent_session_id: 'a' }))
      .rejects.toThrow('a session cannot be its own parent');
    await expect(runSessionAction(context, { action: 'set_parent', session_id: 'a', parent_session_id: 'ghost' }))
      .rejects.toThrow('parent session not found on any of your machines');
    expect(edges('caller').parent).toBeNull();
    expect(edges('a').parent).toBe('caller');
  });

  it('records a parent on another machine in config, and drops the older nested mark so it is read only once', async () => {
    seed('visitor', null, null, { version: '1', type: 'acp', spawnedByRemote: { deviceId: 'dev-old', sessionId: 'old-parent', nested: true } });
    setOtherMachines({ devices: async () => [], deviceRows: async () => [], isThisDevice: async () => false, newAgentPolicy: async () => 'allow', groupFolders: async () => [], runScript: vi.fn(), appSpawn: vi.fn(), sessionHome: vi.fn(),
      sessions: async () => ({
        sessions: [{ deviceId: 'dev-far', label: 'far box', session: { conversationId: 'far', projectId: 'p-far', parentConversationId: null } as SessionpageSessionSummary }],
        unreached: [],
      }),
      archive: async () => undefined,
      appMessage: async () => ({ id: 'unused' }),
      appCall: async () => { throw new Error('no App call is made in this test'); },
      appPut: vi.fn(),
      appBundle: vi.fn(),
      appHistory: async () => { throw new Error('no App call is made in this test'); },
    });

    await runSessionAction(context, { action: 'set_parent', session_id: 'visitor', parent_session_id: 'far' });
    const after = edges('visitor');
    expect(after.parent).toBeNull();
    expect(after.config.parentRemote).toEqual({ deviceId: 'dev-far', sessionId: 'far' });
    expect(after.config.spawnedByRemote).toEqual({ deviceId: 'dev-old', sessionId: 'old-parent' });
    await expect(runSessionAction(context, { action: 'get', session_id: 'visitor' }))
      .resolves.toEqual(expect.objectContaining({ parent_session_id: 'far' }));

    await runSessionAction(context, { action: 'set_parent', session_id: 'visitor', parent_session_id: null });
    expect(edges('visitor').config.parentRemote).toBeUndefined();
    await expect(runSessionAction(context, { action: 'get', session_id: 'visitor' }))
      .resolves.toEqual(expect.objectContaining({ parent_session_id: null }));
  });
});

// spec session-graph「agent 收起会话只有归档」(#6720): the SAME archive a person performs from the session page,
// reachable by an agent for any other session in its project, whoever spawned it.
describe('session_archive', () => {
  const context: SessionCallerContext = {
    sessionId: 'caller',
    projectId: 'project-1',
    workspaceId: 'workspace-1',
  };

  function seedChild(id: string, spawnedBy = 'caller') {
    fixture.sqlite
      .prepare(
        `INSERT INTO sessions (id, project_id, workspace_id, provider, runtime, parent_session_id, spawned_by_session_id, config)
         VALUES (?, 'project-1', 'workspace-1', 'claude', 'acp', ?, ?, ?)`
      )
      .run(id, spawnedBy, spawnedBy, JSON.stringify({ version: '1', type: 'acp', agentDisplayName: `Child ${id}` }));
  }

  function archivedAt(id: string): string | null {
    const row = fixture.sqlite.prepare('SELECT archived_at FROM sessions WHERE id = ?').get(id) as
      | { archived_at: string | null }
      | undefined;
    if (!row) throw new Error(`session ${id} is gone — archive must never remove the row`);
    return row.archived_at;
  }

  it('archives a managed child through archiveSession: runtime stopped, row kept and stamped, its own child untouched', async () => {
    seedChild('child-a');
    seedChild('grandchild', 'child-a');

    // With a child under it the scope has no default: the agent says it, as the person ticks or leaves the box.
    await expect(runSessionAction(context, { action: 'archive', session_id: 'child-a' })).rejects.toThrow(
      'session has 1 child session(s): pass with_children=true to archive them with it, or with_children=false'
    );
    expect(archivedAt('child-a')).toBeNull();
    await expect(runSessionAction(context, { action: 'archive', session_id: 'child-a', with_children: false })).resolves.toEqual({
      session_id: 'child-a',
      archived: true,
      with_children: false,
      children_archived: 0,
    });
    // Runtime stopped = session-life archived it (ACP archive no longer stops the runtime client directly).
    expect(interruptedFor('archive')).toEqual(['child-a']);
    expect(mocks.stopSession).not.toHaveBeenCalled();
    // The row stays, so a person can restore it from session history; its own child is left as it was.
    expect(archivedAt('child-a')).not.toBeNull();
    expect(archivedAt('grandchild')).toBeNull();
    // The renderer drops the row from the session list on this event, as for an archive done in another window.
    expect(mocks.emit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ sessionId: 'child-a', changes: { archivedAt: archivedAt('child-a') } })
    );
  });

  // 归档 = 侧栏不显示、会话历史里在:agent 的读数照列这一行,状态说它已经收起;没归档的兄弟不受影响。
  it('keeps an archived child in session_children and session_get with status archived', async () => {
    seedChild('child-a');
    seedChild('child-b');
    await runSessionAction(context, { action: 'archive', session_id: 'child-a' });

    const children = (await runSessionAction(context, { action: 'children' })) as Array<{ session_id: string; status: unknown }>;
    expect(Object.fromEntries(children.map((row) => [row.session_id, row.status]))).toEqual({
      'child-a': 'archived',
      'child-b': null,
    });
    await expect(runSessionAction(context, { action: 'get', session_id: 'child-a' })).resolves.toMatchObject({
      session_id: 'child-a',
      status: 'archived',
    });
  });

  it('with_children archives the whole subtree, leaf-first, through the same archiveSession', async () => {
    seedChild('child-a');
    seedChild('grandchild', 'child-a');
    seedChild('great-grandchild', 'grandchild');
    seedChild('child-b');

    await expect(
      runSessionAction(context, { action: 'archive', session_id: 'child-a', with_children: true })
    ).resolves.toEqual({ session_id: 'child-a', archived: true, with_children: true, children_archived: 2 });
    expect(interruptedFor('archive')).toEqual([
      'great-grandchild',
      'grandchild',
      'child-a',
    ]);
    expect(mocks.stopSession).not.toHaveBeenCalled();
    for (const id of ['child-a', 'grandchild', 'great-grandchild']) expect(archivedAt(id), id).not.toBeNull();
    expect(archivedAt('child-b')).toBeNull();
  });

  it('says so when the session is already archived instead of reporting a second archive', async () => {
    seedChild('child-a');
    await runSessionAction(context, { action: 'archive', session_id: 'child-a' });
    mocks.lifeInterrupt.mockClear();

    await expect(
      runSessionAction(context, { action: 'archive', session_id: 'child-a' })
    ).rejects.toThrow('session is already archived');
    expect(mocks.lifeInterrupt).not.toHaveBeenCalled();
  });

  it('archives a session in the project it did not spawn, but never itself', async () => {
    fixture.sqlite
      .prepare(
        `INSERT INTO sessions (id, project_id, workspace_id, provider, runtime, config)
         VALUES ('stranger', 'project-1', 'workspace-1', 'claude', 'acp', json_object('version', '1', 'type', 'acp', 'agentDisplayName', 'Stranger'))`
      )
      .run();
    seedChild('sibling', 'stranger');

    await expect(
      runSessionAction(context, { action: 'archive', session_id: 'sibling' })
    ).resolves.toMatchObject({ session_id: 'sibling', archived: true });
    await expect(
      runSessionAction(context, { action: 'archive', session_id: 'stranger' })
    ).resolves.toMatchObject({ session_id: 'stranger', archived: true });
    expect(archivedAt('sibling')).not.toBeNull();
    expect(archivedAt('stranger')).not.toBeNull();

    mocks.lifeInterrupt.mockClear();
    await expect(
      runSessionAction(context, { action: 'archive', session_id: 'caller' })
    ).rejects.toThrow('a session cannot archive itself');
    expect(archivedAt('caller')).toBeNull();
    expect(mocks.lifeInterrupt).not.toHaveBeenCalled();
  });

  // owner 2026-09-30 拍板跨机器之后 `session:<id>` 是账号级地址:本机别的项目里的会话也够得着(别的机器上的由宿主转过去)。
  it('reaches a session in another project on this machine', async () => {
    fixture.sqlite
      .prepare(
        `INSERT INTO sessions (id, project_id, provider, runtime, config)
         VALUES ('elsewhere', 'project-2', 'claude', 'acp', json_object('version', '1', 'type', 'acp', 'agentDisplayName', 'Elsewhere'))`
      )
      .run();
    await expect(
      runSessionAction(context, { action: 'archive', session_id: 'elsewhere' })
    ).resolves.toEqual(expect.objectContaining({ session_id: 'elsewhere', archived: true }));
    expect(archivedAt('elsewhere')).not.toBeNull();
  });

  it('says a session that is on no project of this machine is not here', async () => {
    await expect(
      runSessionAction(context, { action: 'archive', session_id: 'on-another-machine' })
    ).rejects.toThrow('session not found on this machine');
  });
});

  // #1607 A task running on this desktop, watched from another computer: an App's task page reaches that computer too.
  describe('App task pages of a desktop task watched from another computer', () => {
    const viewers = { open: vi.fn(), watching: vi.fn() };
    const target = { projectId: 'project-1', sessionId: 'caller' };
    beforeEach(() => {
      viewers.open.mockReset(); viewers.watching.mockReset();
      mocks.installedExtensions = [{ manifest: { id: 'computer-use', contributes: { tabs: [{ name: 'settings' }, { name: 'preview', perSession: true }] } } }];
      setRemoteSessionViewers(viewers);
    });
    afterEach(() => setRemoteSessionViewers(null));

    it('opens the page in this window and on the computer watching the task', async () => {
      viewers.watching.mockReturnValue(true);
      viewers.open.mockResolvedValue({ opened: true });
      await expect(openSessionAppPagesOfApp(target, 'computer-use')).resolves.toEqual(['computer-use.preview']);
      expect(viewers.open).toHaveBeenCalledWith('caller', { kind: 'app-tab', tabKind: 'computer-use.preview', ifAbsent: true }, 'pinned');
      expect(mocks.emit).toHaveBeenCalledWith(sessionOpenAppInPaneChannel, expect.objectContaining({ sessionId: 'caller', tabKind: 'computer-use.preview', ifAbsent: true }));
    });

    it('asks no other computer when nobody elsewhere is watching (nothing queued for later)', async () => {
      viewers.watching.mockReturnValue(false);
      await expect(openSessionAppPagesOfApp(target, 'computer-use')).resolves.toEqual(['computer-use.preview']);
      expect(viewers.open).not.toHaveBeenCalled();
    });

    it('counts as opened when either side opened it, and fails only when both failed', async () => {
      viewers.watching.mockReturnValue(true);
      mocks.nextOpenFileResult = { success: false, error: 'this window could not' };
      viewers.open.mockResolvedValue({ opened: true });
      await expect(openSessionAppPagesOfApp(target, 'computer-use')).resolves.toEqual(['computer-use.preview']);
      viewers.open.mockRejectedValue(new Error('the watching window could not'));
      await expect(openSessionAppPagesOfApp(target, 'computer-use')).rejects.toThrow('this window could not');
    });
  });

  // #6264 咕咕 server:没有本机渲染层,open_in_tab 交给正看着这条会话的桌面(remote-pane.ts)。
  describe('on a Gugu server (remote pane route)', () => {
    const open = vi.fn();
    beforeEach(() => {
      open.mockReset();
      setRemotePaneOpener({ open, watching: () => true });
    });
    afterEach(() => setRemotePaneOpener(null));

    it('routes a file to the desktop viewing the session and never asks the local renderer', async () => {
      open.mockResolvedValue({ opened: true });
      await expect(runSessionAction(context, { action: 'open_in_tab', path: 'data/report.csv', intent: 'preview' }))
        .resolves.toEqual({ opened: true, path: '/repo/ws-1/data/report.csv', intent: 'preview' });
      expect(open).toHaveBeenCalledWith('caller', { kind: 'file', path: '/repo/ws-1/data/report.csv' }, 'preview', undefined);
      expect(mocks.emit).not.toHaveBeenCalled();
    });

    it('keeps remote pane routing isolated from delayed host inventory broadcasts', async () => {
      const discovery = await vi.importActual<typeof import('../agents/session-discovery')>('../agents/session-discovery');
      let completeInventory = () => {};
      const discoverHost = vi.spyOn(discovery, 'listLocalHarnesses').mockImplementation(async () => {
        // A real inventory can finish its installation scans after list_harnesses has answered.
        completeInventory = () => mocks.emit(agentInstallationStatusUpdatedChannel, { id: 'opencode', status: 'available' });
        return [];
      });
      try {
        await runSessionAction(context, { action: 'list_harnesses' });
        open.mockImplementation(async () => {
          completeInventory();
          return { opened: true };
        });
        await expect(runSessionAction(context, { action: 'open_in_tab', path: 'data/report.csv', intent: 'preview' }))
          .resolves.toEqual({ opened: true, path: '/repo/ws-1/data/report.csv', intent: 'preview' });
        expect(open).toHaveBeenCalledWith('caller', { kind: 'file', path: '/repo/ws-1/data/report.csv' }, 'preview', undefined);
        expect(mocks.emit).not.toHaveBeenCalled();
        expect(discoverHost).not.toHaveBeenCalled();
      } finally {
        discoverHost.mockRestore();
      }
    });

    it('answers at once with a queued result when no desktop has the session open', async () => {
      open.mockResolvedValue({ queued: true });
      await expect(runSessionAction(context, { action: 'open_in_tab', url: 'http://localhost:3000/', intent: 'pinned' }))
        .resolves.toEqual({ opened: false, queued: true, url: 'http://localhost:3000/', intent: 'pinned', note: REMOTE_PANE_QUEUED_NOTE });
      expect(open).toHaveBeenCalledWith('caller', { kind: 'browser', url: 'http://localhost:3000/' }, 'pinned', undefined);
    });

    it('still validates the path on this machine before routing it', async () => {
      mocks.stat.mockResolvedValueOnce({ success: false, error: { message: 'file does not exist: nope.txt' } });
      await expect(runSessionAction(context, { action: 'open_in_tab', path: 'nope.txt', intent: 'pinned' }))
        .rejects.toThrow('file does not exist');
      expect(open).not.toHaveBeenCalled();
    });

    it('refuses a file outside the working directory in plain words', async () => {
      await expect(runSessionAction(context, { action: 'open_in_tab', path: '/etc/hosts', intent: 'pinned' }))
        .rejects.toThrow(describeOutsideWorkspace('/repo/ws-1'));
      expect(open).not.toHaveBeenCalled();
    });

    it('routes a file:// page inside the working directory to the desktop browser tab, as locally', async () => {
      open.mockResolvedValue({ opened: true });
      await expect(runSessionAction(context, { action: 'open_in_tab', url: 'file:///repo/ws-1/site/report.html', intent: 'pinned' }))
        .resolves.toEqual({ opened: true, url: 'file:///repo/ws-1/site/report.html', intent: 'pinned' });
      expect(open).toHaveBeenCalledWith('caller', { kind: 'browser', url: 'file:///repo/ws-1/site/report.html' }, 'pinned', undefined);
      expect(mocks.stat).toHaveBeenCalledWith('/repo/ws-1/site/report.html');
    });

    it('refuses file:// pages outside the working directory, missing ones, and extension tabs fast', async () => {
      await expect(runSessionAction(context, { action: 'open_in_tab', url: 'file:///etc/passwd', intent: 'pinned' }))
        .rejects.toThrow(describePageOutsideWorkspace('/repo/ws-1'));
      await expect(runSessionAction(context, { action: 'open_in_tab', url: 'file:///repo/ws-1/../secret.html', intent: 'pinned' }))
        .rejects.toThrow(describePageOutsideWorkspace('/repo/ws-1'));
      mocks.stat.mockResolvedValueOnce({ success: false, error: { message: 'file does not exist' } });
      await expect(runSessionAction(context, { action: 'open_in_tab', url: 'file:///repo/ws-1/nope.html', intent: 'pinned' }))
        .rejects.toThrow(REMOTE_PANE_PAGE_NOT_FILE);
      // #1607 An App tab is drawn by the desktop showing the task, but only one this machine really has installed.
      await expect(runSessionAction(context, { action: 'open_in_tab', app_tab: 'sheets.grid', intent: 'pinned' }))
        .rejects.toThrow('no installed App with id: sheets');
      expect(open).not.toHaveBeenCalled();
    });

    it('passes the route failure through as the tool error', async () => {
      open.mockRejectedValue(new RemotePaneError('no_browser'));
      await expect(runSessionAction(context, { action: 'open_in_tab', url: 'https://example.com', intent: 'pinned' }))
        .rejects.toThrow('remote tunnel');
    });
  });

// 看与取消主人另一条会话的「已安排」:与 session_archive 同一个口径 —— 这台机器上的任一会话(含已归档),
// 别的机器由宿主按 session_id 路由过来(runRemoteSessionAction)。账号之外的会话不在这个库里,够不着。
describe('schedule_list / schedule_cancel with session_id', () => {
  const context: SessionCallerContext = { sessionId: 'caller', projectId: 'project-1', workspaceId: 'workspace-1' };
  const remoteCaller: RemoteSessionCaller = {
    deviceId: 'device-a', deviceLabel: 'mac1', sessionId: 'remote-caller', agentUserId: 'agent-remote',
    name: 'Claude 7', harness: 'codex', transport: 'acp', model: null, platformModel: null,
  };

  async function seedArchivedWithSchedule(): Promise<string> {
    fixture.sqlite
      .prepare(`INSERT INTO sessions (id, project_id, workspace_id, provider, runtime, config, archived_at)
                VALUES ('patrol', 'project-1', 'workspace-1', 'codex', 'acp', '{"version":"1","type":"acp","agentDisplayName":"Patrol"}', '2026-10-31T21:36:10.836Z')`)
      .run();
    const { runAgentScheduleAction } = await import('../automations/agent-schedules');
    const created = await runAgentScheduleAction(
      { sessionId: 'patrol', projectId: 'project-1', provider: 'codex' },
      { action: 'schedule_create', prompt: 'patrol', cron: '*/30 * * * *', tz: 'UTC' },
    ) as { schedule_id: string };
    return created.schedule_id;
  }

  it('lists and cancels an archived session\'s schedule on this machine; its own id alone is not enough', async () => {
    const id = await seedArchivedWithSchedule();
    await expect(runSessionAction(context, { action: 'schedule_cancel', schedule_id: id })).rejects.toThrow(/no schedule .* of yours/);
    const listed = await runSessionAction(context, { action: 'schedule_list', session_id: 'patrol' }) as { schedules: Array<{ schedule_id: string }> };
    expect(listed.schedules.map((row) => row.schedule_id)).toEqual([id]);
    await expect(runSessionAction(context, { action: 'schedule_cancel', schedule_id: id, session_id: 'caller' }))
      .rejects.toThrow(`no schedule ${id} of session:caller`);
    await expect(runSessionAction(context, { action: 'schedule_cancel', schedule_id: id, session_id: 'patrol' }))
      .resolves.toEqual({ schedule_id: id, cancelled: true });
    expect(fixture.sqlite.prepare('SELECT id FROM automations WHERE agent_session_id = ? AND deleted_at IS NULL').all('patrol')).toEqual([]);
  });

  it('does the same for a caller on another machine, and only with session_id', async () => {
    const id = await seedArchivedWithSchedule();
    await expect(runRemoteSessionAction(remoteCaller, { action: 'schedule_list' })).rejects.toThrow(/without session_id .* no meaning on another machine/);
    const listed = await runRemoteSessionAction(remoteCaller, { action: 'schedule_list', session_id: 'patrol' }) as { schedules: Array<{ schedule_id: string }> };
    expect(listed.schedules.map((row) => row.schedule_id)).toEqual([id]);
    await expect(runRemoteSessionAction(remoteCaller, { action: 'schedule_cancel', schedule_id: id, session_id: 'patrol' }))
      .resolves.toEqual({ schedule_id: id, cancelled: true });
  });

  it('refuses a session that is not in this account\'s task database', async () => {
    await seedArchivedWithSchedule();
    await expect(runSessionAction(context, { action: 'schedule_list', session_id: 'someone-elses' })).rejects.toThrow(/session not found on this machine/);
    await expect(runRemoteSessionAction(remoteCaller, { action: 'schedule_cancel', schedule_id: 'schedule:00000000-0000-4000-8000-000000000000', session_id: 'someone-elses' }))
      .rejects.toThrow(/session not found on this machine/);
  });
});

// Owner 2026-11-16: session_message's reply_to_message_id written short names a delivery this session was given.
describe('receivedMessageIds', () => {
  const A = 'abcdef12-3456-4789-8abc-def012345678';
  const B = 'abcdef12-0000-4000-8000-000000000000';
  function seed(session: string, rows: string[]) {
    fixture.sqlite.prepare(`INSERT INTO sessions (id, project_id, workspace_id, provider, runtime, config) VALUES (?, 'project-1', 'workspace-1', 'codex', 'acp', '{}')`).run(session);
    rows.forEach((content, index) => fixture.sqlite.prepare('INSERT INTO messages (id, session_id, content, sender) VALUES (?, ?, ?, ?)').run(`${session}-${index}`, session, content, 'user'));
  }

  it('reads the msg ids of the envelopes this session was given, and only this session', async () => {
    seed('receiver', [
      `<gugu_delivery route="chat" msg="msg:${A}">hi</gugu_delivery>`,
      `<gugu_delivery route="session-direct" msg="msg:${B}"><reply_to msg="msg:${A}"/>x</gugu_delivery>`,
    ]);
    seed('bystander', [`<gugu_delivery msg="msg:abcdef12-9999-4999-8999-999999999999">y</gugu_delivery>`]);
    expect((await receivedMessageIds('receiver', 'ABCDEF12')).sort()).toEqual([B, A].sort());
    expect(await receivedMessageIds('receiver', 'abcdef12-3')).toEqual([A]);
    expect(await receivedMessageIds('receiver', 'abcdef13')).toEqual([]);
    expect(await receivedMessageIds('receiver', '%%%%%%%%')).toEqual([]);
  });
});
});
