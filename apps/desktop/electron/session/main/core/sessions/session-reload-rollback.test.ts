import { beforeEach, expect, it, vi } from 'vitest';

// A terminal session reloaded for a new thinking level, whose agent comes back on another session: the reload puts
// the old id back and fails. The rest of the host is stubbed to what that path reads.
const h = vi.hoisted(() => ({
  sessions: [] as unknown[][],
  set: vi.fn(async (_sessionId: string, _providerSessionId: string): Promise<unknown> => ({ success: true, data: undefined })),
}));
const session = { id: 's', projectId: 'p', workspaceId: 'w', providerId: 'claude', providerSessionId: 'native-1', runtime: 'pty' };
vi.mock('@main/db/client', () => ({
  db: {
    select: () => ({ from: () => ({ where: async () => [{ config: { type: 'pty', version: '1', effort: 'low' } }] }) }),
    update: () => ({ set: () => ({ where: async () => {} }) }),
  },
}));
vi.mock('@main/core/sessions/getSessions', () => ({ getSessions: vi.fn(async () => h.sessions.shift() ?? []) }));
vi.mock('@main/core/sessions/set-session-id', () => ({ setProviderSessionId: h.set, clearProviderSessionId: vi.fn() }));
vi.mock('@main/core/sessions/session-service', () => ({ sessionService: { ensureSessionMounted: async () => ({ workspaceId: 'w' }) } }));
vi.mock('@main/core/projects/utils', () => ({ resolveWorkspace: async () => ({ id: 'w' }) }));
vi.mock('@gugu/session-plugins/agents', () => ({ resolveSessionpageCredentialLifecycle: () => undefined }));
vi.mock('@main/core/session-timeline/recorded-turn', () => ({ sessionHasRecordedTurn: vi.fn() }));
vi.mock('@main/core/sessions/effort-after-model-choice', () => ({ applyModelChoiceToConfig: async () => {} }));
vi.mock('@main/core/sessions/session-life', () => ({ sessionLife: () => ({ interrupt: async () => {}, startAndAwait: async () => {} }) }));
vi.mock('@main/core/sessions/platform-model-selection', () => ({
  sessionPlatformModel: vi.fn(), forgetSessionPlatformModel: vi.fn(), recordSessionPlatformModel: vi.fn(),
}));
vi.mock('@main/core/usage/model-source-recorder', () => ({ lastModelSource: () => undefined }));
vi.mock('@main/core/sessions/record-unstarted-session-choice', () => ({ recordUnstartedSessionChoice: vi.fn() }));
vi.mock('@main/core/sessions/live-model-switch', () => ({ announceSessionModel: vi.fn(), recordLiveModelSwitch: vi.fn() }));
vi.mock('@main/core/sessions/switched-model-memory', () => ({ armSwitchedModelMemory: vi.fn() }));
vi.mock('@main/core/session-timeline/live-options', () => ({ readSessionOptions: vi.fn() }));
vi.mock('@main/core/acp/controller', () => ({ getAcpRuntimeClient: vi.fn() }));
vi.mock('@main/core/acp/session-summary-reader', () => ({ endRunningReply: vi.fn() }));
vi.mock('@main/core/agents/codex-channel-switch', () => ({ codexChannelSwitchNeedsNewThread: vi.fn() }));
vi.mock('@main/lib/events', () => ({ events: { emit: vi.fn() } }));

import { reloadEmdashSession } from './session-reload';

beforeEach(() => {
  vi.clearAllMocks();
  h.sessions = [[session], [{ ...session, providerSessionId: 'native-2' }]];
});

it('a reload whose agent came back on another session puts the old id back and fails saying so', async () => {
  await expect(reloadEmdashSession({ sessionId: 's', reason: 'effort', effort: 'high' }))
    .rejects.toThrow(/returned a different session \(native-2; expected native-1\)$/);
  expect(h.set).toHaveBeenCalledWith('s', 'native-1');
});

it('a reload whose id could not be put back says that too, beside why it failed', async () => {
  h.set.mockResolvedValueOnce({ success: false, error: { type: 'session-not-found', message: 's' } });
  await expect(reloadEmdashSession({ sessionId: 's', reason: 'effort', effort: 'high' }))
    .rejects.toThrow(/returned a different session \(native-2; expected native-1\); and its session id could not be put back: session-not-found/);
});
