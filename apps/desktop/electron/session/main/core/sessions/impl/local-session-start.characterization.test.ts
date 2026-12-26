import { pluginRegistry } from '@gugu/session-plugins/agents';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveSessionRuntimeCompatible } from '@gugu/session-core/agents/plugins';
import { ensureHooksInstalled } from '@main/core/agent-hooks/hook-config-service';
import { resolveLocalAgentRunContext } from '@main/core/agents/agent-run-context';
import { spawnLocalPty } from '@main/core/pty/local-pty';
import { spillLargePrompt } from '@main/core/sessions/spill-large-prompt';
import { emitSessionSpawnFailure, startupFailureForUser } from '@main/core/sessions/spawn-failure';
import { recordReportedSessionModel } from '../session-reported-model';
import { events } from '@main/lib/events';
import type { Session } from '@shared/core/sessions/sessions';
import { sessionStartStageChannel } from '@shared/core/sessions/sessionEvents';
import { setEmdashPtyChatStartupEnvelope, setEmdashPtySessionpageHook } from './emdash-pty-sessionpage-hook';
import { makeTmuxSessionName, listTmuxSessionNames, killTmuxSession } from '@main/core/pty/tmux-session-name';
import { makePtySessionId } from '@shared/core/pty/ptySessionId';
import { sessionPlatformModel } from '../platform-model-selection';
import { stopSessionByPerson } from '../session-transport-stop';
import { createSessionpagePlatformHooks } from '../../../../../sessionpage/sessionpage-platform-hooks';
import * as platform from '../../../../../sessionpage/sessionpage-platform-model';
import { customModelArmedEffort } from '@main/core/agents/custom-models';
import { sandboxedAround } from '@main/core/acp/sandboxed-projects';
import { setSessionHostCopy } from '@main/core/host-copy';
import { hostCatalog } from '../../../../../../shared/host-localization';
import { LocalSessionProvider } from './local-session';

vi.mock('@main/core/acp/sandboxed-projects', () => ({ sandboxedAround: vi.fn(async () => null) }));
vi.mock('@main/core/acp/sandbox-plan', () => ({ sessionSandboxed: async () => false }));
vi.mock('@gugu/session-core/agents/plugins', async (importOriginal) => ({
  ...await importOriginal<typeof import('@gugu/session-core/agents/plugins')>(),
  resolveSessionRuntimeCompatible: vi.fn(),
}));
vi.mock('@main/core/agent-hooks/hook-config-service', () => ({ ensureHooksInstalled: vi.fn() }));
vi.mock('@main/core/agents/agent-run-context', () => ({ resolveLocalAgentRunContext: vi.fn() }));
vi.mock('@main/core/agents/workspace-trust', () => ({
  workspaceTrustService: { maybeAutoTrust: vi.fn(async () => ({ args: [], env: {} })) },
}));
vi.mock('@main/core/pty/local-pty', () => ({ spawnLocalPty: vi.fn() }));
vi.mock('@main/core/sessions/spill-large-prompt', () => ({ spillLargePrompt: vi.fn() }));
vi.mock('@main/core/sessions/spawn-failure', async (original) => ({
  ...await original<typeof import('@main/core/sessions/spawn-failure')>(), emitSessionSpawnFailure: vi.fn(),
}));
vi.mock('../session-reported-model', () => ({ recordReportedSessionModel: vi.fn(async () => {}) }));
vi.mock('../platform-model-selection', () => ({ sessionPlatformModel: vi.fn(async () => null) }));
vi.mock('@main/lib/events', () => ({ events: { emit: vi.fn(), on: vi.fn(() => () => {}) } }));
vi.mock('@main/worker-manifest', async (importOriginal) => ({
  ...await importOriginal<typeof import('@main/worker-manifest')>(),
  guguMcpStdioRelayEntryPath: () => '/fixtures/mcp-relay.cjs',
}));

const region = vi.hoisted(() => ({ china: false }));
vi.mock('@gugu/core/region', async () => {
  const overseas = await import('../../../../../../../../packages/core/src/region-global');
  const china = await import('../../../../../../../../packages/core/src/region-cn');
  return { ...overseas, get modelRoute() { return region.china ? china.modelRoute : overseas.modelRoute; } };
});

const executable = '/fixtures/kimi';
const session: Session = {
  id: 'local-start-session',
  projectId: 'local-start-project',
  providerId: 'kimi',
  title: 'Local startup',
  lastInteractedAt: null,
  permissionMode: 'edit',
};

vi.mock('@main/core/pty/tmux-session-name', async (original) => ({
  ...await original<typeof import('@main/core/pty/tmux-session-name')>(),
  listTmuxSessionNames: vi.fn(), killTmuxSession: vi.fn(), assertTmuxAvailable: vi.fn(),
}));
vi.mock('@main/core/agents/custom-models', () => ({ customModelArmedEffort: vi.fn() }));
vi.mock('../session-life', () => ({ sessionLife: () => ({ interrupt: vi.fn() }) }));
vi.mock('@main/core/agent-status/agent-status-writer', () => ({ agentStatusWriter: { settleSessionExited: vi.fn(async () => {}), currentReading: () => null } }));
vi.mock('@main/db/client', () => ({
  db: { select: () => ({ from: () => ({ where: () => ({ limit: () => [{ ...session, runtime: 'pty' }] }) }) }) },
}));
vi.mock('../../../../../sessionpage/sessionpage-platform-model', async (original) => ({
  ...await original<typeof platform>(), heldPlatformModelForSession: vi.fn(), platformModelForSession: vi.fn(),
  platformRelaySessionsRestored: vi.fn(), platformModelIsExpired: vi.fn(),
}));

function provider(tmux = false, shellSetup?: string) {
  return new LocalSessionProvider({
    tmux,
    shellSetup,
    projectId: session.projectId,
    sessionPath: '/fixtures/local-start',
    workspaceId: 'local-start-workspace',
    shellProfile: {
      id: 'sh',
      resolvedShellId: 'sh',
      resolvedFromSystem: true,
      executable: 'sh',
      available: true,
      family: 'posix',
      interactiveArgs: ['-i'],
      commandArgs: ['-c'],
    },
    ctx: {
      supportsLocalSpawn: false,
      exec: vi.fn(async () => { throw new Error('Unexpected fixture command'); }),
      execStreaming: vi.fn(async () => { throw new Error('Unexpected fixture command'); }),
      dispose: vi.fn(),
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  region.china = false;
  vi.stubEnv('GUGU_MCP_STDIO_RELAY_ENTRY', '/fixtures/mcp-relay.cjs');
  vi.mocked(resolveLocalAgentRunContext).mockResolvedValue({
    cli: { kind: 'resolved', path: executable },
    env: {},
    configRootEnv: {},
    pinnedEnv: {},
    extraArgs: [],
  });
  vi.mocked(resolveSessionRuntimeCompatible).mockResolvedValue({ executable, harnessVersion: null });
});

afterEach(() => {
  vi.unstubAllEnvs();
  setEmdashPtyChatStartupEnvelope(null);
  setEmdashPtySessionpageHook(null);
});

describe('local session startup through the terminal provider', () => {
  it('#2038 writes native runtime observations through the session backend hook', async () => {
    const boundary = new Error('Stop before fixture PTY spawn');
    setEmdashPtySessionpageHook(async info => {
      info.onProviderModel?.('gpt-6.2-sol', 'harness');
      info.onProviderModel?.('gpt-6.2-astra', 'harness');
      throw boundary;
    });
    await expect(provider().startSession({ ...session, providerId: 'codex' })).rejects.toBe(boundary);
    expect(vi.mocked(recordReportedSessionModel).mock.calls).toEqual([
      [session.id, 'gpt-6.2-sol', 'harness'], [session.id, 'gpt-6.2-astra', 'harness'],
    ]);
    expect(spawnLocalPty).not.toHaveBeenCalled();
  });

  it.each([[false, true], [true, false]])(
    'China edition %s: a terminal session left on the harness model runs on the person’s own account %s',
    async (china, ownAccount) => {
      region.china = china;
      const boundary = new Error('Stop before fixture PTY spawn');
      setEmdashPtySessionpageHook(async () => { throw boundary; });
      const build = vi.spyOn(pluginRegistry.get('claude')!.behavior.prompt!, 'buildCommand');
      await expect(provider().startSession({ ...session, providerId: 'claude' })).rejects.toBe(boundary);
      expect(build).toHaveBeenCalledWith(expect.objectContaining({ ownAccount }));
    });

  it.each([['persistent', 'persistent', 'persistent'], [null, '', undefined]])(
    'a custom model that answers %s starts the terminal command with %j and its session host with %s',
    async (armed, commanded, hosted) => {
      vi.mocked(customModelArmedEffort).mockResolvedValue(armed);
      const boundary = new Error('Stop before fixture PTY spawn');
      const hook = vi.fn(async (_info: { effort?: string }) => { throw boundary; });
      setEmdashPtySessionpageHook(hook);
      const build = vi.spyOn(pluginRegistry.get('codex')!.behavior.prompt!, 'buildCommand');
      const customModel = { kind: 'custom' as const, connectionId: 'relay', modelId: 'relay-model' };
      await expect(provider().startSession({ ...session, providerId: 'codex', customModel, effort: 'persistent' }))
        .rejects.toBe(boundary);
      expect(customModelArmedEffort).toHaveBeenCalledWith('codex', customModel, 'persistent');
      expect(build).toHaveBeenCalledWith(expect.objectContaining({ effort: commanded }));
      expect(hook.mock.calls[0]![0].effort).toBe(hosted);
    });

  it('clears the checking stage and allows a second attempt after a failed version probe', async () => {
    const runner = provider();
    const firstFailure = new Error('first version probe failed');
    const secondFailure = new Error('second version probe failed');
    vi.mocked(resolveSessionRuntimeCompatible)
      .mockRejectedValueOnce(firstFailure)
      .mockRejectedValueOnce(secondFailure);

    await expect(runner.startSession(session)).rejects.toBe(firstFailure);
    await expect(runner.startSession(session)).rejects.toBe(secondFailure);

    const stages = vi.mocked(events.emit).mock.calls
      .filter(([channel]) => channel === sessionStartStageChannel)
      .map(([, payload]) => payload);
    const checking = expect.objectContaining({ sessionId: session.id, stage: 'checking-executable', executable });
    const clear = { sessionId: session.id, stage: null };
    expect(stages).toEqual([checking, clear, checking, clear]);
    expect(emitSessionSpawnFailure).toHaveBeenNthCalledWith(1, session, firstFailure);
    expect(emitSessionSpawnFailure).toHaveBeenNthCalledWith(2, session, secondFailure);
    expect(ensureHooksInstalled).not.toHaveBeenCalled();
    expect(spawnLocalPty).not.toHaveBeenCalled();
  });

  it('rejects a task-chat envelope before resolving, spilling or spawning a keystroke-only prompt', async () => {
    const resolveEnvelope = vi.fn(async () => (text: string) => `unused envelope ${text}`);
    setEmdashPtyChatStartupEnvelope(resolveEnvelope);
    const taskChatSession = { ...session, taskChatId: 'group-1', initialMessageId: 'source-message' };

    await expect(provider().startSession(taskChatSession, undefined, false, 'Start the task'))
      .rejects.toThrow('refusing to keystroke the delivery envelope');

    expect(ensureHooksInstalled).toHaveBeenCalledWith(expect.objectContaining({ providerId: 'kimi' }));
    expect(resolveEnvelope).not.toHaveBeenCalled();
    expect(spillLargePrompt).not.toHaveBeenCalled();
    expect(spawnLocalPty).not.toHaveBeenCalled();
  });

  it('starts nothing when a long first message cannot be written, and a retry lands the same message', async () => {
    const landed: string[] = [];
    setEmdashPtyChatStartupEnvelope(async ({ messageId, text }) => {
      landed.push(`${messageId}: ${text}`);
      return (body) => `<envelope>${body}</envelope>`;
    });
    const noSpace = new Error('ENOSPC: no space left on device');
    const atSpawn = new Error('stop before launching an actual engine');
    vi.mocked(spillLargePrompt)
      .mockRejectedValueOnce(noSpace)
      .mockImplementationOnce(async (text, render) => ({ prompt: render!(text), cleanup: async () => {} }));
    setEmdashPtySessionpageHook(async () => { throw atSpawn; });
    const chatSession: Session = { ...session, providerId: 'claude', startupOrigin: 'chat-page', initialMessageId: 'first-message' };
    const runner = provider();
    await expect(runner.startSession(chatSession, undefined, false, 'the whole text')).rejects.toBe(noSpace);
    expect(emitSessionSpawnFailure).toHaveBeenCalledExactlyOnceWith(chatSession, noSpace);
    expect(spawnLocalPty).not.toHaveBeenCalled();
    await expect(runner.startSession(chatSession, undefined, false, 'the whole text')).rejects.toBe(atSpawn);
    // The same id both times: the chat's write is idempotent on it, so the person's message is there once.
    expect(landed).toEqual(['first-message: the whole text', 'first-message: the whole text']);
  });
});

it.each(['native-session', undefined])('only a manual stop lets a detached legacy terminal reopen (native ID: %s)', async (nativeId) => {
  const pane = makeTmuxSessionName(makePtySessionId(session.projectId, session.id, session.id));
  const panes = new Set([pane]);
  vi.mocked(listTmuxSessionNames).mockResolvedValue(panes);
  vi.mocked(killTmuxSession).mockImplementation(async (_, name) => { panes.delete(name); });
  vi.mocked(sessionPlatformModel).mockResolvedValue({ modelId: 'test-model' });
  let held: platform.SessionpagePlatformModel | null = null;
  vi.mocked(platform.heldPlatformModelForSession).mockImplementation(() => held);
  vi.mocked(platform.platformModelForSession).mockImplementation(async () => {
    held = {
      accessSessionId: 'issued', expiresAt: null, env: {}, model: 'test-model', spawnEnv: {}, clientArgs: [],
      adapterArgs: [], settingsDocumentPath: null, platformProvider: null, contextWindow: null,
      reasoningEfforts: null, modelCapability: null, switchableModels: [],
    };
    return held;
  });
  const hooks = createSessionpagePlatformHooks({
    env: {}, authProvider: () => null,
    provisionDeps: {
      getAuth: async () => null, resolveDeviceId: async () => null,
      provisionOneTrip: async () => { throw new Error('unexpected provisioning'); },
    },
  });
  const atSpawn = new Error('stop before launching an actual engine');
  const launches: unknown[] = [];
  setEmdashPtySessionpageHook(async info => {
    const result = await hooks.ptyPlatform(info);
    launches.push([info.start, info.resumeProviderSessionId, result.reusedHeld]);
    throw atSpawn;
  });
  const open = () => provider(true).startSession({ ...session, providerSessionId: nativeId }, undefined, Boolean(nativeId));
  await expect(open()).rejects.toMatchObject({ awaitsPerson: true, message: 'gugu-models:previous-terminal' });
  const retryError = await open().catch((error: Error) => error);
  expect(retryError).toMatchObject({ awaitsPerson: true });
  expect(startupFailureForUser(new Error((retryError as Error).message))).toMatchObject({ message: 'gugu-models:previous-terminal' });
  expect(killTmuxSession).not.toHaveBeenCalled();
  expect(platform.platformModelForSession).not.toHaveBeenCalled();
  await stopSessionByPerson(session.id);
  expect(killTmuxSession).toHaveBeenCalledExactlyOnceWith(expect.anything(), pane);
  await expect(open()).rejects.toBe(atSpawn);
  panes.add(pane);
  await expect(open()).rejects.toBe(atSpawn);
  expect(launches).toEqual([['fresh', nativeId, false], ['reattach', nativeId, true]]);
  expect(platform.platformModelForSession).toHaveBeenCalledTimes(1);
});

// `@@@scripts-by-hand`: a page that is there, or a message, starts a session that was there before; nobody asked for that.
it.each([
  ['in any project', null, true, false, true, {}],
  ['where a sandbox has run', '/fixtures', true, false, false, {}],
  ['where a sandbox has run, asked by a person', '/fixtures', true, true, true, {}],
  ['where a sandbox has run, a new one a person made', '/fixtures', false, false, true, {}],
  ['where a sandbox has run, a new one an automation made', '/fixtures', false, false, false, { automationRunId: 'run' }],
  ['where a sandbox has run, a new one an agent made', '/fixtures', false, false, false, { spawnedBySessionId: 'agent' }],
  ['where a sandbox has run, a new one an App made', '/fixtures', false, false, false, { spawnedByExtensionId: 'app' }],
  ['where a sandbox has run, a new one an agent made, asked by a person', '/fixtures', false, true, true, { spawnedBySessionId: 'agent' }],
  ['where no sandbox has run, a new one an agent made', null, false, false, true, { spawnedBySessionId: 'agent' }],
] as const)('a session %s: shellSetup runs', async (_, around, resuming, byPerson, runs, made) => {
  setSessionHostCopy(hostCatalog('en-US').sessionHost);
  vi.mocked(sandboxedAround).mockResolvedValue(around);
  vi.mocked(spawnLocalPty).mockReturnValue({ isWritable: () => true, write: () => {}, resize: () => {}, kill: () => {}, onData: () => {}, onExit: (end: (info: { exitCode: number }) => void) => { setTimeout(() => end({ exitCode: 127 })); } } as never);
  await provider(false, 'prepare-shell').startSession({ ...session, ...made, providerSessionId: 'native' }, undefined, resuming, undefined, undefined, byPerson).catch(() => {});
  expect(vi.mocked(spawnLocalPty).mock.calls[0]![0].args.join(' ').includes('prepare-shell')).toBe(runs);
  // What the person reads when it does not come up says so, and what to do.
  const said = vi.mocked(events.emit).mock.calls.map(([, payload]) => (payload as { message?: string }).message).find(Boolean);
  if (runs) expect(said).not.toContain('shellSetup');
  else expect(said).toMatch(/shellSetup uses, so it was not run.*choose Retry, which runs it/);
});
