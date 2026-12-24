import { beforeEach, describe, expect, it, vi } from 'vitest';
import { draftPullRequest } from './draft-pull-request';

const mocks = vi.hoisted(() => ({
  resolveCustomModel: vi.fn(),
  sessionPlatformModel: vi.fn(),
  draftWithConnection: vi.fn(),
  draftWithHarness: vi.fn(),
}));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('@main/core/git/worktree/mutations', () => ({
  worktreeOf: async () => ({ getBranchChanges: async () => ({ commits: '### a', files: 'f', diff: 'd', template: '', cut: [] }) }),
}));
vi.mock('@main/core/sessions/getSessions', () => ({
  getSessions: async () => [{ id: 's1', providerId: 'opencode', model: 'connection:c1/m-1' }],
}));
vi.mock('@main/core/sessions/platform-model-selection', () => ({ sessionPlatformModel: mocks.sessionPlatformModel }));
vi.mock('@main/core/agents/custom-models', () => ({ resolveCustomModel: mocks.resolveCustomModel }));
vi.mock('./connection-draft', () => ({ draftWithConnection: mocks.draftWithConnection }));
vi.mock('./harness-draft', () => ({ draftWithHarness: mocks.draftWithHarness }));
vi.mock('./platform-draft-hook', () => ({ getPlatformDraftResolver: () => null }));

const draft = () => draftPullRequest('p1', 'w1', { sessionId: 's1', base: { kind: 'branch', branch: { type: 'local', branch: 'main' } }, requestId: 'r1' });

describe('draftPullRequest', () => {
  beforeEach(() => vi.clearAllMocks());

  it('sends a session on its own API connection to that connection, never through the harness', async () => {
    mocks.resolveCustomModel.mockResolvedValue({ name: 'My relay', models: ['m-1'], endpoint: 'e', apiKey: 'k', protocol: 'openai-chat-completions' });
    mocks.draftWithConnection.mockResolvedValue({ ok: true, text: '{"title":"T","body":"B"}' });
    await expect(draft()).resolves.toEqual({
      success: true,
      data: { title: 'T', body: 'B', drafter: { providerId: null, connection: 'My relay', model: 'm-1' }, cut: [] },
    });
    expect(mocks.draftWithHarness).not.toHaveBeenCalled();
  });

  it('does not fall back to the harness when the connection names no model', async () => {
    mocks.resolveCustomModel.mockResolvedValue({ name: 'My relay', models: [] });
    await expect(draft()).resolves.toEqual({ success: false, error: { type: 'unsupported_harness' } });
    expect(mocks.draftWithHarness).not.toHaveBeenCalled();
    expect(mocks.draftWithConnection).not.toHaveBeenCalled();
  });
});
