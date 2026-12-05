import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveSessionRuntimeCompatible } from '@gugu/session-core/agents/plugins';
import { ensureHooksInstalled } from '@main/core/agent-hooks/hook-config-service';
import { resolveLocalAgentRunContext } from '@main/core/agents/agent-run-context';
import { spawnLocalPty } from '@main/core/pty/local-pty';
import { spillLargePrompt } from '@main/core/sessions/spill-large-prompt';
import { emitSessionSpawnFailure } from '@main/core/sessions/spawn-failure';
import { recordReportedSessionModel } from '../session-reported-model';
import { events } from '@main/lib/events';
import type { Session } from '@shared/core/sessions/sessions';
import { sessionStartStageChannel } from '@shared/core/sessions/sessionEvents';
import { setEmdashPtyChatStartupEnvelope, setEmdashPtySessionpageHook } from './emdash-pty-sessionpage-hook';
import { LocalSessionProvider } from './local-session';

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
vi.mock('@main/core/sessions/spawn-failure', () => ({ emitSessionSpawnFailure: vi.fn() }));
vi.mock('../session-reported-model', () => ({ recordReportedSessionModel: vi.fn(async () => {}) }));
vi.mock('../platform-model-selection', () => ({ sessionPlatformModel: vi.fn(async () => null) }));
vi.mock('@main/lib/events', () => ({ events: { emit: vi.fn(), on: vi.fn(() => () => {}) } }));
vi.mock('@main/worker-manifest', async (importOriginal) => ({
  ...await importOriginal<typeof import('@main/worker-manifest')>(),
  guguMcpStdioRelayEntryPath: () => '/fixtures/mcp-relay.cjs',
}));

const executable = '/fixtures/kimi';
const session: Session = {
  id: 'local-start-session',
  projectId: 'local-start-project',
  providerId: 'kimi',
  title: 'Local startup',
  lastInteractedAt: null,
  permissionMode: 'edit',
};

function provider() {
  return new LocalSessionProvider({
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
    const resolveEnvelope = vi.fn(async () => 'unused envelope');
    setEmdashPtyChatStartupEnvelope(resolveEnvelope);
    const taskChatSession = { ...session, taskChatId: 'group-1', initialMessageId: 'source-message' };

    await expect(provider().startSession(taskChatSession, undefined, false, 'Start the task'))
      .rejects.toThrow('refusing to keystroke the delivery envelope');

    expect(ensureHooksInstalled).toHaveBeenCalledWith(expect.objectContaining({ providerId: 'kimi' }));
    expect(resolveEnvelope).not.toHaveBeenCalled();
    expect(spillLargePrompt).not.toHaveBeenCalled();
    expect(spawnLocalPty).not.toHaveBeenCalled();
  });
});
