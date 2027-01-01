vi.mock('../agents/agent-run-context', () => ({
  resolveLocalAgentRunContext: async (_provider: string, options: {role: string}) => {
    state.calls.push(`codex.prepare:${options.role}`);
  },
}));
vi.mock('@main/core/agents/custom-models', () => ({ listCustomModels: async () => [] }));
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * 设备 RPC 建会话在一台还没装所选 harness 的机器上(#6264 product spec 第 6 条):
 * 先装、再建;装失败就一行都不写、把「装失败」那句人话回给发起方。
 * 建任务那条管线本身(prepare/commit/finalize/launch、ACP 启动、终端腿 hydrate)在别处有覆盖,
 * 这里全换成记账桩,只看「装」这一步在管线里的位置与结果。
 */

const state = vi.hoisted(() => ({
  agentStatus: 'missing' as string,
  terminalOnly: [] as string[],
  commitCount: 0, finalizeCount: 0,
  calls: [] as string[],
  createParams: [] as Array<{ projectId: string; sessionType?: string }>,
  acpStart: { success: true } as { success: boolean; error?: unknown },
  warnings: [] as Array<Record<string, unknown>>,
  warningCalls: [] as unknown[][],
  /** 固定原因码进日志走一次动态 import(见 create-session.ts logCreateFailure):写进来的那一刻告诉用例。 */
  warned: Promise.withResolvers<void>(),
  failures: new Map<string, string>(),
  startInputs: [] as Array<Record<string, unknown>>,
  hydrateError: null as Error | null,
  /** session-life (owner of ACP sessions): creation turns become pending rows; an empty creation queue is a start. */
  lifeEnqueued: [] as Array<Record<string, unknown>>,
  lifeEnqueueError: null as Error | null,
  withdraw: vi.fn(),
  legacyImportGuard: vi.fn(async () => { throw Object.assign(new Error('Missing configuration marker'), { code: 'AGENT_HOME_IMPORT_REQUIRED' }); }),
}));

vi.mock('@main/core/sessions/session-birth-identity', () => ({ withdrawRefusedCreation: state.withdraw }));

vi.mock('@main/core/sessions/session-life', () => ({
  sessionLife: () => ({
    enqueue: (input: Record<string, unknown>) => {
      state.calls.push('life.enqueue');
      if (state.lifeEnqueueError) throw state.lifeEnqueueError;
      state.lifeEnqueued.push(input);
      return { seq: state.lifeEnqueued.length, state: 'queued' };
    },
    start: () => { state.calls.push('life.start'); },
    awaitStartIdentity: () => { state.calls.push('life.awaitStartIdentity'); return { outcome: Promise.resolve('bound'), cancel: () => {} }; },
  }),
}));
vi.mock('./start-failures', () => ({
  recordStartFailure: (id: string, code: string) => state.failures.set(id, code),
  clearStartFailure: (id: string) => state.failures.delete(id),
  readStartFailure: (id: string) => state.failures.get(id) ?? null,
}));

vi.mock('@main/lib/logger', () => ({
  log: {
    info: () => {},
    warn: (...args: unknown[]) => {
      state.warnings.push(args[0] as Record<string, unknown>);
      state.warningCalls.push(args);
      state.warned.resolve();
    },
  },
}));

vi.mock('@main/db/client', () => {
  const chain = {
    from: () => chain,
    where: () => chain,
    limit: async () => [{ id: 'proj-1', repositoryWorkspaceId: 'ws-1', config: { agentDisplayName: 'Codex 1' } }],
  };
  return {
    db: {
      select: () => chain,
      transaction: (fn: (tx: unknown) => void) => fn({}),
    },
  };
});

// 这台电脑的「终端」开关开着:新任务也照样走通用(owner 10-28)。
vi.mock('@main/core/settings/settings-service', () => ({
  appSettingsService: { get: async (key: string) => (key === 'terminal' ? { enabled: true } : {}) },
}));
vi.mock('../sessions/platform-model-selection', () => ({ sessionPlatformModel: async () => undefined }));

vi.mock('@main/core/agents/agent-homes', () => ({ assertAgentHomeImportedForSession: state.legacyImportGuard }));
vi.mock('@main/core/agents/controller', () => ({
  agentsController: {
    list: async () => ['codex', 'kimi', ...state.terminalOnly].map((id) => ({
      id,
      name: id === 'codex' ? 'Codex' : 'Kimi',
      status: state.agentStatus,
      capabilities: {
        acp: { kind: 'supported', liveSettings: { fast: { channel: 'acp-config-option', ack: 'ack-read-back' } } },
        sessionViews: state.terminalOnly.includes(id) ? ['code'] : ['general', 'code'],
        permissionModes: ['plan', 'read-only', 'edit', 'full-access'],
      },
    })),
  },
}));

vi.mock('@shared/core/agents/agent-payload', () => ({
  agentOffersSessionView: (capabilities: { sessionViews: string[] }, view: string) =>
    capabilities.sessionViews.includes(view),
  agentSupportsPermissionMode: (capabilities: { permissionModes: string[] }, mode: string) =>
    capabilities.permissionModes.includes(mode),
}));

vi.mock('@main/core/projects/operations/openProject', () => ({
  openProject: async () => ({ success: true, data: { repositoryWorkspaceId: 'ws-1' } }),
}));

vi.mock('@main/core/projects/operations/project-folders', () => ({
  listProjectFolderRefs: async (projectId: string) => projectId === 'proj-1'
    ? [
        { workspaceId: 'ws-1', kind: 'root', path: '/work/site', attachedAt: null },
        { workspaceId: 'ws-docs', kind: 'attached', path: '/work/docs', attachedAt: '2026-10-20T00:00:00.000Z' },
      ]
    : undefined,
  getProjectOwningAttachedFolder: async (path: string) => path === '/work/docs' ? { id: 'proj-1' } : undefined,
}));

vi.mock('@main/core/projects/operations/getProjects', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@main/core/projects/operations/getProjects')>()),
  getLocalProjectByPath: async (path: string) => path === '/work/site' ? { id: 'proj-1' } : undefined,
}));

vi.mock('@shared/core/sessions/random-session-name', () => ({ randomSessionName: () => 'task-name' }));

vi.mock('@main/core/sessions/operations/createSession', () => ({
  prepareCreateSession: async (params: { projectId: string; sessionType?: string }) => {
    state.calls.push('prepareCreateSession');
    state.createParams.push(params);
    return { success: true, data: {} };
  },
  commitCreateSession: () => { state.commitCount++; return {}; },
  creationAdmitted: async () => ({ success: true, data: undefined }),
  finalizeCreateSession: () => { state.finalizeCount++; return { session: {} }; },
}));

vi.mock('@main/core/sessions/session-service', () => ({
  sessionService: {
    provisionWorkspace: async () => ({ success: true, data: { workspaceId: 'ws-1', path: '/tmp/p' } }),
    ensureSessionMounted: async () => ({ workspaceId: 'ws-1', path: '/tmp/p' }),
  },
}));

vi.mock('@main/core/acp/controller', () => ({
  getAcpRuntimeClient: async () => ({
    startSession: async (request: { input: Record<string, unknown> }) => {
      state.calls.push('acp.startSession');
      state.startInputs.push(request.input);
      return state.acpStart;
    },
  }),
}));

vi.mock('@main/core/agents/session-platform-model-catalog', () => ({
  listLocalPlatformModels: async () => ({
    models: ['platform:deep', 'platform:shallow', 'platform:gpt-x'].map(id => ({ id })),
    meta: { available: true },
  }),
}));

vi.mock('@main/core/acp/acp-start-input', () => ({ acpStartInputFor: () => ({}) }));

// The row maps back to a session carrying the creation facts createSession wrote (initialSession config).
vi.mock('@main/core/sessions/getSessions', () => ({
  getSessions: async () => [{
    id: currentSessionId(),
    ...((state.createParams.at(-1) as { sessionConfig?: { initialSession?: Record<string, unknown> } } | undefined)?.sessionConfig?.initialSession ?? {}),
  }],
}));

vi.mock('@main/core/sessions/hydrateSession', () => ({
  hydrateSession: async () => {
    state.calls.push('hydrateSession');
    if (state.hydrateError) throw state.hydrateError;
  },
}));

// createSession 的 conversationId 是 randomUUID —— 让 getSessions 桩认得它。
let lastUuid = '';
vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  return {
    ...actual,
    randomUUID: () => {
      lastUuid = actual.randomUUID();
      return lastUuid;
    },
  };
});
function currentSessionId(): string {
  return lastUuid;
}

// createModels(#6264):目录探针 + 那台机器的登录读数。
const probe = vi.hoisted(() => ({
  auth: { success: true, data: { kind: 'unauthenticated' } } as unknown,
  authThrows: false,
  efforts: [] as string[],
  modelEfforts: {} as Record<string, string[]>,
  fast: false,
}));
vi.mock('@main/core/agents/session-discovery', async importOriginal => ({
  isHarnessModelChoice: (await importOriginal<typeof import('@main/core/agents/session-discovery')>()).isHarnessModelChoice,
  listLocalModels: async () => ({
    harness_id: 'codex',
    transport: 'acp',
    models: [
      { id: 'luna', name: 'Luna', source: 'harness' },
      { id: 'gpt-6-astra', name: 'GPT-6-Astra', source: 'harness' },
      { id: 'platform:deep', name: 'Deep', source: 'gugu', reasoning_efforts: ['high'] },
      { id: 'platform:shallow', name: 'Shallow', source: 'gugu', reasoning_efforts: ['low'] },
    ],
    selected: 'gpt-6-astra',
    efforts: [],
    selected_effort: null,
    harness_catalog: { source: 'live-acp', state: 'ready' },
    gugu_catalog: { available: true },
  }),
  probeHarnessCatalogState: async (_harness: string, _transport: string, model?: string) => ({ kind: 'ready', models: [], selected: model ?? null, efforts: (model && probe.modelEfforts[model] || probe.efforts).map(id => ({ id, name: id })), selectedEffort: null, ...(probe.fast ? { fastMode: { configId: 'fast', selected: 'off', available: [{ id: 'on', name: 'On' }, { id: 'off', name: 'Off' }] } } : {}) }),
}));
vi.mock('@main/core/agent-config/runtime-process/host', () => ({
  getAgentConfigRuntimeClient: async () => ({ modelCredential: async () => ({ success: true, data: 'unknown' }) }),
}));
const readAuth = async () => {
  if (probe.authThrows) throw new Error('worker down');
  const result = probe.auth as {
    success: boolean;
    data?: { kind: 'authenticated' | 'unauthenticated' | 'unknown'; reason?: 'expired' };
  };
  return result.success ? result.data ?? null : null;
};

const { createSession, createModels, startSession, autoReviewOffReason } = await import('./create-session');
const { AgentInstallFailedError } = await import('@main/core/agents/ensure-agent-installed');

describe('createSession reasoning effort validation', () => {
  beforeEach(() => { state.agentStatus = 'available'; state.calls = []; state.createParams = []; state.lifeEnqueued = []; probe.efforts = []; probe.modelEfforts = {}; });
  afterEach(() => { probe.efforts = []; probe.modelEfforts = {}; });

  it.each([{ effort: 'high' }, { fastMode: true }])('validates and stores the decoded legacy Codex choice %j', async settings => {
    const discovery = await import('@main/core/agents/session-discovery');
    const read = discovery.probeHarnessCatalogState;
    const check = vi.spyOn(discovery, 'probeHarnessCatalogState').mockImplementation(async (harness, transport, model) =>
      model === 'luna' ? read(harness, transport, model) : { kind: 'unavailable', reason: 'Only luna is offered' });
    probe.modelEfforts = { luna: ['high'] };
    probe.fast = true;
    try {
      const result = await createSession({
        projectId: 'proj-1', harness: 'codex', model: 'subscription:old-account:luna', prompt: 'hi', ...settings,
      });
      expect.soft(check.mock.calls.map(call => call[2])).toEqual(['luna']);
      expect(result).toEqual({ ok: true, value: expect.anything() });
      expect(state.createParams[0]).toMatchObject({ sessionConfig: { initialSession: { model: 'luna', platformModel: null, ...settings } } });
    } finally {
      check.mockRestore();
      probe.fast = false;
    }
  });

  it('uses the installed expert when the agent is created, without changing its prompt', async () => {
    const request = { projectId: 'proj-1', harness: 'codex', model: 'gpt-6-astra', prompt: 'hi' };
    expect((await createSession({ ...request, expertId: 'market:designer' })).ok).toBe(false);
    expect(state.createParams).toHaveLength(0);
    const expertId = 'dc478abd-cc19-488b-a0e7-5076bf83acff';
    expect((await createSession({ ...request, expertId })).ok).toBe(true);
    expect(state.createParams[0]).toMatchObject({ birthExpert: { expertId } });
    expect(state.lifeEnqueued).toMatchObject([{ sessionId: currentSessionId(), text: request.prompt }]);
  });

  it('keeps a harness-advertised level, including names outside any static list', async () => {
    probe.efforts = ['native-level'];
    const result = await createSession({ projectId: 'proj-1', harness: 'codex', model: 'gpt-6-astra', prompt: 'hi', effort: 'native-level' });
    expect(result.ok).toBe(true);
    expect(state.calls[0]).toBe('codex.prepare:acp');
    expect(state.createParams[0]).toMatchObject({ sessionConfig: { initialSession: { effort: 'native-level' } } });
  });

  it('stores advertised Persistent unchanged and rejects it on a model that does not report it', async () => {
    probe.modelEfforts = { 'gpt-6-astra': ['high', 'ultra', 'persistent'], 'native-shallow': ['high'] };
    const request = { projectId: 'proj-1', harness: 'codex', prompt: 'hi', effort: 'persistent' };
    expect((await createSession({ ...request, model: 'gpt-6-astra' })).ok).toBe(true);
    expect(state.createParams[0]).toMatchObject({ sessionConfig: { initialSession: { effort: 'persistent' } } });
    expect(await createSession({ ...request, model: 'native-shallow' }))
      .toMatchObject({ ok: false, error: { code: 'effort_rejected' } });
    expect(state.createParams).toHaveLength(1);
  });

  it.each([{ offered: [] }, { offered: ['low'] }])('rejects an unoffered level before creating a row (offered=$offered)', async ({ offered }) => {
    probe.efforts = offered;
    const result = await createSession({ projectId: 'proj-1', harness: 'codex', prompt: 'hi', effort: 'high' });
    expect(result).toMatchObject({ ok: false, error: { code: 'effort_rejected', message: expect.stringContaining("'high'") } });
    expect(state.createParams).toEqual([]);
    expect(state.calls).not.toContain('acp.startSession');
  });

  it('validates the selected platform model rather than another model\'s levels', async () => {
    probe.efforts = ['low', 'high'];
    expect((await createSession({ projectId: 'proj-1', harness: 'codex', model: 'platform:deep', prompt: 'hi', effort: 'high' })).ok).toBe(true);
    expect(await createSession({ projectId: 'proj-1', harness: 'codex', model: 'platform:shallow', prompt: 'hi', effort: 'high' }))
      .toMatchObject({ ok: false, error: { code: 'effort_rejected' } });
    expect(state.createParams).toHaveLength(1);
  });

  it('validates a non-default native model against its own live axis', async () => {
    probe.efforts = ['low', 'high'];
    probe.modelEfforts = { 'native-shallow': ['low'], 'native-deep': ['native-level'] };
    expect(await createSession({ projectId: 'proj-1', harness: 'codex', model: 'native-shallow', prompt: 'hi', effort: 'high' }))
      .toMatchObject({ ok: false, error: { code: 'effort_rejected' } });
    expect((await createSession({ projectId: 'proj-1', harness: 'codex', model: 'native-deep', prompt: 'hi', effort: 'native-level' })).ok).toBe(true);
    expect(state.createParams).toHaveLength(1);
  });
});

describe('createSession:所选 harness 在这台机器上还没装', () => {
  beforeEach(() => {
    state.agentStatus = 'missing';
    state.calls = [];
    state.createParams = [];
    state.acpStart = { success: true };
    state.warnings = [];
    state.warned = Promise.withResolvers<void>();
    state.lifeEnqueued = [];
    state.lifeEnqueueError = null;
  });

  it('admits a Codex session on a fresh host without checking for configuration import', async () => {
    const result = await createSession({ projectId: 'proj-1', harness: 'codex', prompt: 'hi' }, { ensureAgentInstalled: async () => {} });
    expect(result.ok).toBe(true);
    expect(state.calls).toContain('prepareCreateSession');
  });

  it('returns a new session identity limit verbatim to the requesting device and withdraws only that row', async () => {
    const message = '智能体已到上限（137/137）。归档不用的就能再建。';
    state.hydrateError = new Error(message);
    try {
      const result = await createSession({ projectId: 'proj-1', harness: 'codex', prompt: 'hi', sessionView: 'code' }, { ensureAgentInstalled: async () => {} });
      expect(result).toEqual({ ok: false, error: { code: 'create_task_failed', message } });
      expect(state.withdraw).toHaveBeenCalledExactlyOnceWith('proj-1', currentSessionId());
    } finally {
      state.hydrateError = null;
    }
  });

  it('admits an upgraded Kimi session even when the previous configuration gate would reject it', async () => {
    state.agentStatus = 'available';
    state.legacyImportGuard.mockClear();
    const result = await createSession({ projectId: 'proj-1', harness: 'kimi', prompt: 'hi' });
    expect(result.ok).toBe(true);
    expect(state.calls).toContain('prepareCreateSession');
    expect(state.legacyImportGuard).not.toHaveBeenCalled();
  });

  // #639 后续(owner 10-28):「终端」开关只管终端入口显不显示,新任务没说展示时永远走通用 —— 群里「新任务」卡片交给
  // agent 的那一条也是这样;要编程(终端)的人在会话里再开终端页签。
  it('没说展示:走通用(acp),❌ 跟终端开关进编程', async () => {
    const result = await createSession({ projectId: 'proj-1', harness: 'codex', prompt: 'hi' }, { ensureAgentInstalled: async () => {} });
    expect(result.ok).toBe(true);
    // The ACP leg: the first sentence is the session's first pending row; session-life starts it (no direct runtime start).
    expect(state.calls).toContain('life.enqueue');
    expect(state.calls).not.toContain('acp.startSession');
    expect(state.calls).not.toContain('hydrateSession');
    expect(state.lifeEnqueued).toEqual([{
      sessionId: currentSessionId(), messageId: `${currentSessionId()}:creation:0`, text: 'hi', kind: 'ordinary',
      turn: { kind: 'prompt', origin: 'manual' },
    }]);
    // Its startup outcome is the session's own lifecycle, not this call's answer.
    expect(result.ok && result.value).not.toHaveProperty('startFailure');
  });

  for (const sessionView of ['general', 'code'] as const) {
    it(`${sessionView}:先装(同一个 ensureAgentInstalled),装完再建任务、起会话`, async () => {
      const ensureAgentInstalled = vi.fn(async () => {
        state.calls.push('ensureAgentInstalled');
      });
      const result = await createSession(
        { projectId: 'proj-1', harness: 'codex', prompt: 'hi', sessionView },
        { ensureAgentInstalled }
      );
      expect(result.ok).toBe(true);
      expect(ensureAgentInstalled).toHaveBeenCalledWith('codex', sessionView === 'general' ? 'acp' : 'tui');
      expect(state.calls).toEqual([
        'ensureAgentInstalled',
        'prepareCreateSession',
        ...(sessionView === 'general' ? ['life.awaitStartIdentity', 'life.enqueue'] : ['hydrateSession']),
      ]);
    });
  }

  // 任务的 type 由 createSession 按项目定(任务工作区 = standalone,项目里 = task),与会话页新建任务同一处;
  // 这里写死 standalone 时,手机 / 远端建在项目里的会话落进侧栏「任务」区、项目下面看不见。
  it('不替 createTask 定任务的 type', async () => {
    await createSession({ projectId: 'proj-1', harness: 'codex', prompt: 'hi', sessionView: 'general' }, { ensureAgentInstalled: async () => {} });
    expect(state.createParams).toEqual([expect.objectContaining({ projectId: 'proj-1' })]);
    expect(state.createParams[0]).not.toHaveProperty('taskType');
  });

  // 手机从群成员里建:请求带的群原样交给建会话那一步(birthGroup),不带就不出现这一格。
  it('请求带了群:交给建会话的 birthGroup(群成员里建的,不是任务座位)', async () => {
    await createSession({ projectId: 'proj-1', harness: 'codex', prompt: 'hi', sessionView: 'general', chatId: 'chat-group-1' }, { ensureAgentInstalled: async () => {} });
    await createSession({ projectId: 'proj-1', harness: 'codex', prompt: 'hi', sessionView: 'general' }, { ensureAgentInstalled: async () => {} });
    expect(state.createParams[0]).toMatchObject({ birthGroup: { chatId: 'chat-group-1', asTask: false } });
    expect(state.createParams[1]).not.toHaveProperty('birthGroup');
  });

  it.each([[true, true], [false, undefined], [undefined, undefined]] as const)('a phone asking for the sandbox (%s) is what the new session is born with', async (sandbox, born) => {
    await createSession({ projectId: 'proj-1', harness: 'codex', prompt: 'hi', sessionView: 'general', sandbox }, { ensureAgentInstalled: async () => {} });
    const { initialSession } = (state.createParams[0] as unknown as { sessionConfig: { initialSession: { sandbox?: boolean } } }).sessionConfig;
    expect(initialSession.sandbox).toBe(born);
  });

  // GUYI-AI/gugu#446 手机在项目里派任务:首句落成那个群里的 Agent 卡(稳定 id 回给手机),agent 坐任务座位。
  it('派任务:首句带上卡的稳定 id 与派出的群,进群坐任务座位,卡的 id 回给发起方', async () => {
    const result = await createSession(
      { projectId: 'proj-1', harness: 'codex', prompt: '修好登录页', sessionView: 'general', chatId: 'chat-project-1', taskChatId: 'chat-project-1' },
      { ensureAgentInstalled: async () => {} }
    );
    expect(result.ok).toBe(true);
    const taskMessageId = result.ok ? result.value.taskMessageId : undefined;
    expect(taskMessageId).toMatch(/^[0-9a-f-]{36}$/);
    expect(state.createParams[0]).toMatchObject({
      birthGroup: { chatId: 'chat-project-1', asTask: true },
      sessionConfig: { initialSession: { taskChatId: 'chat-project-1', initialMessageId: taskMessageId, startupOrigin: 'session-page' } },
    });
    // The task's first sentence is admitted under the card's stable id, typed so its gugu message lands first.
    expect(state.lifeEnqueued).toEqual([expect.objectContaining({
      messageId: taskMessageId, text: '修好登录页', turn: { kind: 'chat-page-first-turn' },
    })]);
  });

  it('不派任务:不铸卡的 id,回执里也没有这一格', async () => {
    const result = await createSession({ projectId: 'proj-1', harness: 'codex', prompt: 'hi', sessionView: 'general' }, { ensureAgentInstalled: async () => {} });
    expect(result.ok && result.value).not.toHaveProperty('taskMessageId');
    const initialSession = (state.createParams[0] as unknown as { sessionConfig: { initialSession: Record<string, unknown> } }).sessionConfig.initialSession;
    expect(initialSession).not.toHaveProperty('taskChatId');
    expect(initialSession).not.toHaveProperty('initialMessageId');
  });

  // #2296 手机新建会话:首句的乐观气泡与落地那条要同一个身份,所以首句以手机铸的那个 id 进待发行(桌面新建任务同一做法)。
  it('请求带了首句 id:首句以这个 id 进待发行', async () => {
    const result = await createSession(
      { projectId: 'proj-1', harness: 'codex', prompt: 'hi', sessionView: 'general', initialMessageId: 'phone-first-input' },
      { ensureAgentInstalled: async () => {} }
    );
    expect(result.ok).toBe(true);
    expect(state.lifeEnqueued).toEqual([{
      sessionId: currentSessionId(), messageId: 'phone-first-input', text: 'hi', kind: 'ordinary',
      turn: { kind: 'prompt', origin: 'manual' },
    }]);
    expect(state.createParams[0]).toMatchObject({
      sessionConfig: { initialSession: { initialMessageId: 'phone-first-input', startupOrigin: 'session-page' } },
    });
    expect(result.ok && result.value).not.toHaveProperty('taskMessageId');
  });

  // #2296 混搭:旧手机的建会话请求不带 initialMessageId。新宿主对它的处理与改前逐字一样:首句仍是 `<会话>:creation:0`,
  // 会话文档里没有 initialMessageId(旧手机的乐观首句照旧在这一行出现时换一次 id,不多不少)。
  it('旧手机请求(不带首句 id):与改前一样,首句以 <会话>:creation:0 进待发行', async () => {
    const result = await createSession({ projectId: 'proj-1', harness: 'codex', prompt: 'hi', sessionView: 'general' }, { ensureAgentInstalled: async () => {} });
    expect(result.ok).toBe(true);
    expect(state.lifeEnqueued).toEqual([{
      sessionId: currentSessionId(), messageId: `${currentSessionId()}:creation:0`, text: 'hi', kind: 'ordinary',
      turn: { kind: 'prompt', origin: 'manual' },
    }]);
    const initialSession = (state.createParams[0] as unknown as { sessionConfig: { initialSession: Record<string, unknown> } }).sessionConfig.initialSession;
    expect(initialSession).not.toHaveProperty('initialMessageId');
    expect(initialSession).toMatchObject({ startupOrigin: 'session-page' });
  });

  it('cwd:在项目挂的那个文件夹里开工;不是这个项目的文件夹就拒,一行都不写', async () => {
    await createSession({ projectId: 'proj-1', harness: 'codex', prompt: 'hi', sessionView: 'general', cwd: '/work/docs/' }, { ensureAgentInstalled: async () => {} });
    expect(state.createParams[0]).toMatchObject({ workspaceConfig: { workspace: { kind: 'repository-instance', workspaceId: 'ws-docs' } } });
    const rejected = await createSession({ projectId: 'proj-1', harness: 'codex', prompt: 'hi', sessionView: 'general', cwd: '/elsewhere' }, { ensureAgentInstalled: async () => {} });
    expect(rejected).toMatchObject({ ok: false, error: { code: 'folder_not_in_project' } });
    expect(state.createParams).toHaveLength(1);
  });

  // The phone sends only the folder it picked (no project): the session starts in that folder's project, ❌ the task workspace.
  it('cwd without a project: the folder decides the project; a folder of no project is refused, nothing written', async () => {
    await createSession({ harness: 'codex', prompt: 'hi', sessionView: 'general', cwd: '/work/docs' }, { ensureAgentInstalled: async () => {} });
    expect(state.createParams[0]).toMatchObject({ projectId: 'proj-1', workspaceConfig: { workspace: { kind: 'repository-instance', workspaceId: 'ws-docs' } } });
    await createSession({ harness: 'codex', prompt: 'hi', sessionView: 'general', cwd: '/work/site' }, { ensureAgentInstalled: async () => {} });
    expect(state.createParams[1]).toMatchObject({ projectId: 'proj-1', workspaceConfig: { workspace: { workspaceId: 'ws-1' } } });
    const rejected = await createSession({ harness: 'codex', prompt: 'hi', sessionView: 'general', cwd: '/elsewhere' }, { ensureAgentInstalled: async () => {} });
    expect(rejected).toMatchObject({ ok: false, error: { code: 'folder_not_in_project' } });
    expect(state.createParams).toHaveLength(2);
  });

  it('已经装好:不去装', async () => {
    state.agentStatus = 'available';
    const ensureAgentInstalled = vi.fn(async () => {});
    const result = await createSession({ projectId: 'proj-1', harness: 'kimi', prompt: 'hi' }, { ensureAgentInstalled });
    expect(result.ok).toBe(true);
    expect(ensureAgentInstalled).not.toHaveBeenCalled();
  });

  it('装失败:harness_install_failed + 那句人话,任务一行都没建', async () => {
    const ensureAgentInstalled = vi.fn(async () => {
      throw new AgentInstallFailedError('codex', { type: 'unsupported-host', message: 'no mise' });
    });
    const result = await createSession(
      { projectId: 'proj-1', harness: 'codex', prompt: 'hi', sessionView: 'code' },
      { ensureAgentInstalled }
    );
    expect(result).toEqual({
      ok: false,
      error: { code: 'harness_install_failed', message: expect.stringContaining('在这台机器上安装 codex 失败') },
    });
    expect(state.calls).not.toContain('prepareCreateSession');
  });

  it('装的那一步抛了别的异常(探测失败之类):同一个码、同一句开头,❌ 不是裸错误', async () => {
    const ensureAgentInstalled = vi.fn(async () => {
      throw new Error('probe exploded');
    });
    const result = await createSession({ projectId: 'proj-1', harness: 'codex', prompt: 'hi' }, { ensureAgentInstalled });
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'harness_install_failed', message: expect.stringMatching(/安装 codex 失败.*probe exploded/) },
    });
  });
});

describe('createSession:会话行写下之后 agent 没起来(#6264 会话照样打得开)', () => {
  beforeEach(() => {
    state.agentStatus = 'available';
    state.calls = [];
    state.warnings = [];
    state.warned = Promise.withResolvers<void>();
    state.failures.clear();
    state.hydrateError = null;
    state.lifeEnqueued = [];
    state.lifeEnqueueError = null;
  });

  // Retargeted to the terminal leg (sessionView code → hydrate): an ACP startup failure is now session-life's failed
  // state and never comes back through createSession; the classification still applies where the start is synchronous.
  it('适配器模块解析不到:照常返回会话(带原因码 harness_runtime_missing),原因码记在这台机器上,原文不进日志', async () => {
    const raw = "Cannot find module '@agentclientprotocol/claude-agent-acp/dist/index.js'\nRequire stack:\n- /home/a/.gugu-server/versions/0.2.113/app/dist-electron/registry-x.js";
    state.hydrateError = new Error(raw);
    const result = await createSession(
      { projectId: 'proj-1', harness: 'codex', prompt: 'hi', sessionView: 'code' },
      { ensureAgentInstalled: async () => {} }
    );
    expect(result).toMatchObject({ ok: true, value: { conversationId: currentSessionId(), startFailure: 'harness_runtime_missing' } });
    expect(JSON.stringify(result)).not.toMatch(/Cannot find module|Require stack|dist-electron/);
    expect(state.failures.get(currentSessionId())).toBe('harness_runtime_missing');
    await state.warned.promise;
    expect(state.warnings).toHaveLength(1);
    expect(state.warnings[0]).toEqual({ scope: 'session-timeline/create', code: 'harness_runtime_missing', retry: false });
    expect(JSON.stringify(state.warnings)).not.toMatch(/Cannot find module|Require stack|dist-electron|\/home\//);
    expect(state.warningCalls.at(-1)).toEqual([state.warnings[0], '在这台机器上建会话/起会话失败']);
    expect(JSON.stringify(state.warningCalls.at(-1))).not.toMatch(/Cannot find module|Require stack|dist-electron|\/home\//);
  });

  it('选了咕咕提供的模型、签平台额度那一趟连不上:原因码 platform_model_unreachable,❌ 把网关那句原文回给发起方', async () => {
    const raw = 'error sending request for url (http://gugu-newapi:3000/api/status): client error (Connect): dns error';
    state.hydrateError = new Error(raw);
    const result = await createSession(
      { projectId: 'proj-1', harness: 'codex', prompt: 'hi', sessionView: 'code', model: 'platform:gpt-x' },
      { ensureAgentInstalled: async () => {} }
    );
    expect(result).toMatchObject({ ok: true, value: { startFailure: 'platform_model_unreachable' } });
    expect(JSON.stringify(result)).not.toContain('gugu-newapi');
  });

  // ACP: the only synchronous start failure left is session-life refusing the admission itself.
  it('别的起不来原因:照常返回会话,原因码 session_start_failed', async () => {
    state.lifeEnqueueError = new Error('spawn EACCES');
    const result = await createSession(
      { projectId: 'proj-1', harness: 'codex', prompt: 'hi', sessionView: 'general' },
      { ensureAgentInstalled: async () => {} }
    );
    expect(result).toMatchObject({ ok: true, value: { startFailure: 'session_start_failed' } });
  });

  it('会话行写下之前的失败仍然留在新建页:合成邮箱和路径不进实际logger', async () => {
    const result = await createSession(
      { projectId: 'proj-1', harness: 'synthetic@example.test/Users/private', prompt: 'hi' },
      { ensureAgentInstalled: async () => {} }
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'harness_not_found' } });
    await state.warned.promise;
    expect(state.warnings).toHaveLength(1);
    expect(state.warnings[0]).toEqual({ scope: 'session-timeline/create', code: 'harness_not_found', retry: false });
    expect(JSON.stringify(state.warnings)).not.toMatch(/synthetic@example|Users|private/);
    expect(state.warningCalls.at(-1)).toEqual([state.warnings[0], '在这台机器上建会话/起会话失败']);
    expect(JSON.stringify(state.warningCalls.at(-1))).not.toMatch(/synthetic@example|Users|private/);
  });
});

describe('startSession:再试一次', () => {
  beforeEach(() => {
    state.calls = [];
    state.warnings = [];
    state.warned = Promise.withResolvers<void>();
    state.failures.clear();
    state.hydrateError = null;
  });

  it('起来了:清掉记着的原因码', async () => {
    state.failures.set('proj-1', 'session_start_failed');
    await expect(startSession('proj-1')).resolves.toEqual({ ok: true, value: { started: true } });
    expect(state.calls).toContain('hydrateSession');
    expect(state.failures.has('proj-1')).toBe(false);
  });

  it('还是起不来:报原因码、记下来', async () => {
    state.hydrateError = new Error('Not logged in · Please run /login');
    await expect(startSession('proj-1')).resolves.toMatchObject({ ok: false, error: { code: 'agent_signed_out' } });
    expect(state.failures.get('proj-1')).toBe('agent_signed_out');
  });

  it('keeps retry diagnostics out of every actual logger argument while preserving the original failure', async () => {
    const raw = 'Not logged in · Please run /login; /private/edge-log-sentinel/receipt.json; retry.owner@example.invalid';
    state.warningCalls = [];
    state.hydrateError = new Error(raw);

    await expect(startSession('proj-1')).resolves.toMatchObject({
      ok: false, error: { code: 'agent_signed_out', message: raw },
    });
    await state.warned.promise;

    expect(state.calls).toContain('hydrateSession');
    expect(state.failures.get('proj-1')).toBe('agent_signed_out');
    expect(state.warningCalls).toEqual([[
      { scope: 'session-timeline/create', code: 'agent_signed_out', retry: true },
      '在这台机器上建会话/起会话失败',
    ]]);
    expect(JSON.stringify(state.warningCalls)).not.toMatch(/edge-log-sentinel|retry\.owner@example\.invalid|receipt\.json|Not logged in/);
  });
});

describe('createModels:那台机器上这家登没登(#6264 探针漏判)', () => {
  beforeEach(() => {
    state.agentStatus = 'available';
    probe.authThrows = false;
  });

  it('目录探针说 ready,登录读数照实报「没登录」—— 两个读数各说各的', async () => {
    // codex 经 app-server 没登录也列得出自家目录(实测 CODEX_HOME 为空时 session/new 照样回 7 个模型)。
    probe.auth = { success: true, data: { kind: 'unauthenticated' } };
    const result = await createModels({ harness: 'codex', sessionView: 'general' }, { readAuth });
    expect(result).toMatchObject({ ok: true, value: { harnessState: 'ready', harnessAuth: 'signed-out' } });
  });

  it('#6264 登录已失效:signed-out 并带 harnessAuthExpired;普通没登录不带', async () => {
    probe.auth = { success: true, data: { kind: 'unauthenticated', reason: 'expired' } };
    expect(await createModels({ harness: 'codex' }, { readAuth })).toMatchObject({
      ok: true,
      value: { harnessAuth: 'signed-out', harnessAuthExpired: true },
    });
    probe.auth = { success: true, data: { kind: 'unauthenticated' } };
    const plain = await createModels({ harness: 'codex' }, { readAuth });
    expect(plain.ok && plain.value).not.toHaveProperty('harnessAuthExpired');
  });

  it('登上了 = signed-in;读不出 = unknown(界面维持原判断)', async () => {
    probe.auth = { success: true, data: { kind: 'authenticated', account: 'alice' } };
    expect(await createModels({ harness: 'codex' }, { readAuth })).toMatchObject({ ok: true, value: { harnessAuth: 'signed-in' } });
    probe.auth = { success: false, error: { type: 'unknown-provider', providerId: 'codex' } };
    expect(await createModels({ harness: 'codex' }, { readAuth })).toMatchObject({ ok: true, value: { harnessAuth: 'unknown' } });
    probe.authThrows = true;
    expect(await createModels({ harness: 'codex' }, { readAuth })).toMatchObject({ ok: true, value: { harnessAuth: 'unknown' } });
  });
});


describe('mobile creation Fast reaches the shared initial document', () => {
  beforeEach(() => { state.agentStatus = 'available'; state.calls = []; state.createParams = []; probe.fast = true; });
  afterEach(() => { probe.fast = false; });
  it('returns a target-bound native group and retains native reasoning choices', async () => {
    probe.modelEfforts['gpt-6-astra'] = ['provider-specific-level'];
    expect(await createModels({ harness: 'codex', model: 'gpt-6-astra' }, { readAuth })).toMatchObject({ ok: true, value: {
      fast: { model: 'gpt-6-astra', selected: 'off' }, efforts: [{ id: 'provider-specific-level' }],
    } });
    delete probe.modelEfforts['gpt-6-astra'];
  });
  it.each([true, false])('preserves explicit native Fast intent %s', async fastMode => {
    expect((await createSession({ projectId: 'proj-1', harness: 'codex', model: 'gpt-6-astra', prompt: 'hi', fastMode })).ok).toBe(true);
    expect(state.createParams[0]).toMatchObject({ sessionConfig: { initialSession: { fastMode, model: 'gpt-6-astra', platformModel: null } } });
  });
  it.each([undefined, 'platform:deep'])('rejects enabled Fast without an explicit native target %s', async model => {
    expect(await createSession({ projectId: 'proj-1', harness: 'codex', model, prompt: 'hi', fastMode: true })).toMatchObject({ ok: false, error: { code: 'fast_rejected' } });
    expect(state.createParams).toEqual([]);
  });
  it('rejects capability lost between catalog read and creation', async () => {
    probe.fast = false;
    expect(await createSession({ projectId: 'proj-1', harness: 'codex', model: 'gpt-6-astra', prompt: 'hi', fastMode: true })).toMatchObject({ ok: false, error: { code: 'fast_rejected' } });
    expect(state.createParams).toEqual([]);
  });
  it('hides Fast on the credit-billed catalog', async () => {
    const result = await createModels({ harness: 'codex', model: 'platform:deep' }, { readAuth });
    expect(result.ok && result.value.fast).toBeUndefined();
  });
});


describe('a first turn with files', () => {
  const messageId = 'cd19884e-fbc1-48b4-a9e8-50ef2774fe35';
  const photoLine = '[photo.png](gugu-file://83f78a54-dd2e-464e-a3f2-63830653f64c)';
  beforeEach(() => {
    state.agentStatus = 'available'; state.calls = []; state.createParams = []; state.commitCount = 0; state.finalizeCount = 0;
    state.lifeEnqueued = []; state.lifeEnqueueError = null; state.acpStart = { success: true };
    probe.fast = false; probe.efforts = []; probe.modelEfforts = {};
  });
  const initial = () => (state.createParams[0] as unknown as { sessionConfig: { initialSession: Record<string, unknown> } }).sessionConfig.initialSession;
  it('creates a named resident from a phone without queuing a blank message', async () => {
    const request = { projectId: 'proj-1', harness: 'codex', title: '小河', prompt: '' };
    expect((await createSession(request)).ok).toBe(false);
    expect((await createSession({ ...request, resident: true })).ok).toBe(true);
    expect(initial()).toMatchObject({ title: '小河', origin: { kind: 'resident' } });
    expect(initial()).not.toHaveProperty('initialQueue');
    expect(initial()).not.toHaveProperty('initialPrompt');
    expect(state.lifeEnqueued).toEqual([]);
  });
  it('files for the DM: created with no first turn, the file names its first utterance; the caller sends the turn', async () => {
    expect((await createSession({ projectId: 'proj-1', harness: 'codex', prompt: '', initialMessageId: messageId, fileNames: ['photo.png', 'notes.txt'] })).ok).toBe(true);
    expect(initial()).toMatchObject({ initialMessageId: messageId, origin: { kind: 'create', firstUtterance: 'photo.png notes.txt' } });
    expect(initial()).not.toHaveProperty('initialQueue'); expect(initial()).not.toHaveProperty('initialPrompt');
    expect(state.lifeEnqueued).toEqual([]);
  });
  it('files already in the card\'s chat: linked after the first turn\'s words; the words title it', async () => {
    const result = await createSession({ projectId: 'proj-1', harness: 'codex', prompt: `look\n\n${photoLine}`, taskChatId: 'source-group' });
    expect(result).toMatchObject({ ok: true, value: { taskMessageId: expect.any(String) } });
    expect(initial()).toMatchObject({ taskChatId: 'source-group', origin: { kind: 'create', firstUtterance: 'look' },
      initialQueue: [{ text: `look\n\n${photoLine}`, origin: 'manual' }] });
  });
  it('a client from before the links sends files beside the words: they become its file lines (legacy shim)', async () => {
    const legacy = { itemId: 'item-photo', name: 'photo.png', mimeType: 'image/png', sizeBytes: 3, promptText: '[附件] photo.png (image/png)' };
    expect((await createSession({ projectId: 'proj-1', harness: 'codex', prompt: 'look', taskChatId: 'source-group', files: [legacy] } as never)).ok).toBe(true);
    expect(initial()).toMatchObject({ initialQueue: [{ text: 'look\n\n[photo.png](gugu-file://item-photo)', origin: 'manual' }] });
  });
  it.each([
    { fileNames: [''] },
  ])('refuses first-turn files it cannot carry: %o', async (fields) => {
    expect(await createSession({ projectId: 'proj-1', harness: 'codex', prompt: 'look', ...fields })).toMatchObject({ ok: false, error: { code: 'invalid_request' } });
    expect(state.createParams).toEqual([]);
  });
  it('keeps ordinary creation on the existing first-message admission path', async () => {
    expect((await createSession({ projectId: 'proj-1', harness: 'codex', prompt: 'ordinary' })).ok).toBe(true);
    expect(state.lifeEnqueued).toHaveLength(1);
    expect(state.createParams[0]).toMatchObject({ sessionConfig: { initialSession: { initialQueue: [{ text: 'ordinary', origin: 'manual' }] } } });
  });
});

describe('autoReviewOffReason: why Auto mode is off on the create menu (#3940)', () => {
  const signedOut = { cliVersion: '2.1.318', versionFloor: true, versionTooOld: false, nativeReady: false, nativeReviewer: false };

  it('a Gugu-model session on a machine with no Claude login shows the host reason, not "cannot confirm"', () => {
    expect(autoReviewOffReason({ ...signedOut, hostVerdict: true, hostReason: 'taskConfig.reviewNoReviewer' }))
      .toBe('taskConfig.reviewNoReviewer');
    expect(autoReviewOffReason({ ...signedOut, hostVerdict: true, hostReason: 'taskConfig.reviewMainModelUnsupported' }))
      .toBe('taskConfig.reviewMainModelUnsupported');
  });

  it('the CLI version still comes first: unknown, then too old', () => {
    expect(autoReviewOffReason({ ...signedOut, cliVersion: undefined, hostVerdict: true, hostReason: 'taskConfig.reviewNoReviewer' }))
      .toBe('taskConfig.reviewEligibilityUnknown');
    expect(autoReviewOffReason({ ...signedOut, versionTooOld: true, hostVerdict: true, hostReason: 'taskConfig.reviewNoReviewer' }))
      .toBe('taskConfig.reviewVersionUnsupported');
  });

  it('an unknown version is no reason for a harness without a version floor: a CLI that does not offer Auto says so', () => {
    // Codex declares no minimum version, so the host never reads it. A signed-in Codex whose own modes lack auto-review
    // (0.153.0) must not read as "eligibility could not be confirmed".
    const codex = { cliVersion: undefined, versionFloor: false, versionTooOld: false, hostVerdict: false, hostReason: undefined };
    expect(autoReviewOffReason({ ...codex, nativeReady: true, nativeReviewer: false })).toBe('taskConfig.reviewNativeUnavailable');
    expect(autoReviewOffReason({ ...codex, nativeReady: false, nativeReviewer: false })).toBe('taskConfig.reviewEligibilityUnknown');
    expect(autoReviewOffReason({ ...codex, nativeReady: true, nativeReviewer: true })).toBe('taskConfig.reviewUnavailable');
  });

  it('a native login keeps the native reasons', () => {
    expect(autoReviewOffReason({ ...signedOut, hostVerdict: false, hostReason: undefined })).toBe('taskConfig.reviewEligibilityUnknown');
    expect(autoReviewOffReason({ ...signedOut, nativeReady: true, hostVerdict: false, hostReason: undefined }))
      .toBe('taskConfig.reviewNativeUnavailable');
    expect(autoReviewOffReason({ ...signedOut, nativeReady: true, nativeReviewer: true, hostVerdict: false, hostReason: undefined }))
      .toBe('taskConfig.reviewUnavailable');
  });
});

describe('which agents a phone can start', () => {
  afterEach(() => { state.terminalOnly = []; });

  it('offers an agent with a chat view although gugu reads no record of its own, and not one with only a terminal', async () => {
    state.terminalOnly = ['terminal-only'];
    const { harnessOptions } = await import('./create-session');
    expect(Object.fromEntries((await harnessOptions()).map((option) => [option.id, option.watchable])))
      .toEqual({ codex: true, kimi: true, 'terminal-only': false });
  });
});
