import { beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  resolve: vi.fn(), sandboxed: vi.fn(),
  plan: vi.fn(async () => ({ sandbox: { write: ['/project', '/own'] }, configRootEnv: { CONFIG: '/own' } })),
}));
vi.mock('@main/core/agents/agent-run-context', () => ({ resolveLocalAgentRunContext: h.resolve }));
vi.mock('../sandbox-plan', async (original) => ({ ...(await original<object>()), planSandbox: h.plan, sessionSandboxed: h.sandboxed }));

import { withHostResolvedCli } from './host';

const context = () => ({ cli: { kind: 'resolved', path: '/bin/engine' }, env: { PATH: '/usr/bin' }, configRootEnv: { CONFIG: '/shared' }, pinnedEnv: { OFF: '1' }, extraArgs: ['--mine'] });
beforeEach(() => { vi.clearAllMocks(); h.resolve.mockImplementation(async () => context()); });

it.each(['claude', 'codex'])('starts a %s outside the sandbox exactly as resolved: its program, variables, arguments and config folder', async (providerId) => {
  h.sandboxed.mockResolvedValue(false);
  const { input } = await withHostResolvedCli({ input: { providerId, sessionId: 's', cwd: '/project' } });
  expect(input).toEqual({ providerId, sessionId: 's', cwd: '/project', runContext: context() });
  expect(h.resolve).toHaveBeenCalledWith(providerId, expect.not.objectContaining({ sandboxed: expect.anything() }));
  expect(h.plan).not.toHaveBeenCalled();
});

it('gives a sandboxed one its own config folder in place of the shared one, and nothing else new', async () => {
  h.sandboxed.mockResolvedValue(true);
  const { input } = await withHostResolvedCli({ input: { providerId: 'claude', sessionId: 's', cwd: '/project' } });
  expect(input.runContext).toEqual({ ...context(), sandbox: { write: ['/project', '/own'] }, configRootEnv: { CONFIG: '/own' } });
});
